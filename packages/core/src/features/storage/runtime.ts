import type { NbtPathNode, TextFormat } from "../../command/arguments.ts";
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import { irTextFormat } from "../../command/ir-codec.ts";
import type { NbtCompound, NbtTag } from "../../nbt/nbt.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { copyNbt, copyPlainNbt, ensureNbtPath, insertNbtPath, mergeNbt, removeNbtPath, setNbtPath, type ListOptions } from "../../runtime/nbt-mutation.ts";
import { getNbtPath } from "../../runtime/nbt-path.ts";

const fail = (error: string): Extract<ExecutionResult, {success: false}> => ({success: false, error});
const result = (count: number): ExecutionResult => count ? {success: true, result: count} : fail("nothing changed");
const argument = (nodes: ParsedNode[], name: string) => nodes.find(n => n.kind === "argument" && n.name === name)?.value;
const resource = (nodes: ParsedNode[], name: string): string | undefined => { const v = argument(nodes, name); return v?.kind === "resource" ? v.id : undefined; };
const path = (nodes: ParsedNode[], name: string): NbtPathNode[] | undefined => { const v = argument(nodes, name); return v?.kind === "nbtPath" ? v.path : undefined; };
const number = (nodes: ParsedNode[], name: string): number | undefined => { const v = argument(nodes, name); return v?.kind === "number" ? v.value : undefined; };
const value = (nodes: ParsedNode[], name: string): NbtTag | undefined => { const v = argument(nodes, name); return v?.kind === "nbt" ? v.value : undefined; };

/** Primitive SNBT strings. Floating-point exponent/float formatting needs Java-specific rounding. */
function stringSource(tag: NbtTag): string | undefined {
  switch (tag.type) {
    case "string": return tag.value;
    case "byte": return `${tag.value}b`;
    case "short": return `${tag.value}s`;
    case "int": return String(tag.value);
    case "long": return `${tag.value}L`;
    case "double": {
      if (!Number.isFinite(tag.value) || (tag.value !== 0 && (Math.abs(tag.value) < 0.001 || Math.abs(tag.value) >= 1e7))) return;
      const text = String(tag.value);
      return text + (Number.isInteger(tag.value) ? ".0" : "") + "d";
    }
    default: return;
  }
}

/** Whether NBT lists (storage, block and entity NBT) hold mixed types: since 1.21.5, the version that brought the SNBT text format (#1533, #1577). */
export const storageLists = (textFormat: TextFormat | undefined): ListOptions => ({mixed: textFormat !== "json"});

/** Runtime-owned storage state; missing storage reads as an empty compound. */
export class StorageState {
  /**
   * Replacing or removing an entry here is seen by the host through the value's identity. Mutating a stored compound in
   * place must start from get or writable, which mark the ID as possibly changed (#573).
   */
  readonly values = new Map<string, NbtCompound>();
  #touched = new Set<string>();
  get(id: string): NbtCompound { this.#touched.add(id); return this.values.get(id) ?? {type: "compound", value: new Map()}; }
  writable(id: string): NbtCompound { this.#touched.add(id); let v = this.values.get(id); if (!v) { v = {type: "compound", value: new Map()}; this.values.set(id, v); } return v; }
  /** Return the IDs handed out by get or writable since the previous call (a read also counts) and start a new set (#573). */
  takeTouched(): ReadonlySet<string> { const touched = this.#touched; this.#touched = new Set(); return touched; }
}

/**
 * The result of `data get` for one selected tag: a floored numeric value, or the size of a compound, list, array or string.
 * Java clamps the result to the int range (datapack/data-get-int-range).
 */
export function dataGetResult(tag: NbtTag, scale?: number): ExecutionResult {
  if (scale !== undefined && typeof tag.value !== "number" && typeof tag.value !== "bigint") return fail("scaled data must be numeric");
  let n: number;
  if (typeof tag.value === "number" || typeof tag.value === "bigint") n = Number(tag.value);
  else if (tag.type === "compound") n = tag.value.size;
  else n = tag.value.length;
  return {success: true, result: Math.max(-2147483648, Math.min(2147483647, Math.floor(n * (scale ?? 1)))) || 0};
}

type Failure = Extract<ExecutionResult, {success: false}>;

/** The substring of each `data modify … string` source tag. */
function stringValues(nodes: ParsedNode[], source: readonly NbtTag[]): NbtTag[] | Failure {
  const values: NbtTag[] = [];
  for (const tag of source) {
    if (tag.type !== "string" && typeof tag.value !== "number" && typeof tag.value !== "bigint") return fail("string source must be a string or number");
    const text = stringSource(tag);
    if (text === undefined) return fail("unsupported floating-point string source: Java SNBT formatting required");
    const length = text.length;
    const startArg = number(nodes, "start") ?? 0, endArg = number(nodes, "end") ?? length;
    const start = startArg < 0 ? length + startArg : startArg;
    const end = endArg < 0 ? length + endArg : endArg;
    if (start < 0 || end > length || start > end) return fail("substring bounds");
    values.push({type: "string", value: text.slice(start, end)});
  }
  return values;
}

/** Reads the NBT that `from|string entity|block` names. Storage sources are read here. */
export type SourceReader = (kind: string, node: ParsedNode, path: NbtPathNode[] | undefined) => NbtTag[] | Failure;

/** The values a `data modify` operation inserts, copied or converted from their source. */
export function modificationValues(nodes: ParsedNode[], storage: StorageState, readSource?: SourceReader): NbtTag[] | Failure {
  const direct = value(nodes, "value");
  if (direct) return [direct];
  const index = nodes.findIndex((n, i) => i > 3 && n.kind === "literal" && (n.name === "from" || n.name === "string"));
  const kind = nodes[index + 1]?.name, source = nodes[index + 2];
  if (index < 0 || !kind || !source) return fail("unsupported storage value source");
  const sourcePath = path(nodes, "sourcePath");
  let tags: NbtTag[] | Failure;
  if (kind === "storage" && source.value?.kind === "resource") {
    const root = storage.get(source.value.id);
    tags = sourcePath ? getNbtPath(root, sourcePath) : [root];
  } else tags = readSource?.(kind, source, sourcePath) ?? fail("unsupported storage value source");
  if (!Array.isArray(tags)) return tags;
  if (nodes[index]!.name === "string") return stringValues(nodes, tags);
  return tags.map(copyNbt);
}

/** Apply `data merge|modify|remove` to a root. `root` is called once the arguments are known to be valid. */
export function editNbt(nodes: ParsedNode[], root: () => NbtCompound, values: NbtTag[], options?: ListOptions): ExecutionResult {
  const op = nodes[0]?.name;
  if (op === "merge") {
    const nbt = value(nodes, "nbt");
    return nbt?.type === "compound" ? result(mergeNbt(root(), nbt) ? 1 : 0) : fail("invalid merge value");
  }
  if (op === "remove") { const p = path(nodes, "path"); return p ? result(removeNbtPath(root(), p)) : fail("missing path"); }
  if (op !== "modify") return fail("unsupported storage operation");
  const targetPath = path(nodes, "targetPath");
  if (!targetPath) return fail("missing target path");
  const operation = nodes[4]?.name;
  if (!values.length) return fail("source path missing");
  if (operation === "set") return result(setNbtPath(root(), targetPath, values[values.length - 1]!, options));
  if (operation === "merge") {
    if (!values.every(v => v.type === "compound")) return fail("merge values must be compounds");
    let count = 0;
    for (const target of ensureNbtPath(root(), targetPath, {type: "compound", value: new Map()}, options)) {
      // Java stops at the first other type, keeping what earlier targets received (#1536).
      if (target.type !== "compound") return fail("expected a compound at the target path");
      let changed = false;
      for (const v of values) if (v.type === "compound" && mergeNbt(target, v)) changed = true;
      if (changed) count++;
    }
    return result(count);
  }
  if (operation === "insert" || operation === "prepend" || operation === "append") {
    const index = operation === "prepend" ? 0 : operation === "append" ? -1 : number(nodes, "index");
    if (index === undefined) return fail("missing index");
    const target = root();
    ensureNbtPath(target, targetPath, {type: "list", elementType: "end", value: []}, options);
    return result(insertNbtPath(target, targetPath, index, values, options));
  }
  return fail("unsupported storage modification");
}

/** Execute supported storage commands, rejecting other sources and operations. */
export function executeStorageCommand(storage: StorageState, ir: CommandIR, readSource?: SourceReader): ExecutionResult {
  const command = ir.command!, nodes = command.nodes;
  if (command.name !== "data" || nodes[1]?.name !== "storage") return fail("unsupported data source");
  const id = resource(nodes, "target");
  if (!id) return fail("missing storage target");
  const op = nodes[0]?.name;
  if (op === "get") {
    const p = path(nodes, "path"); const matches = p ? getNbtPath(storage.get(id), p) : [storage.get(id)];
    if (matches.length !== 1) return fail("expected one value");
    return p ? dataGetResult(matches[0]!, number(nodes, "scale")) : {success: true, result: 1};
  }
  const values = op === "modify" ? modificationValues(nodes, storage, readSource) : [];
  if (!Array.isArray(values)) return values;
  return editNbt(nodes, () => op === "remove" ? storage.get(id) : storage.writable(id), values.map(copyPlainNbt), storageLists(irTextFormat(ir)));
}
