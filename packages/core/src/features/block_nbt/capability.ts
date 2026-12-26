// Which block NBT the runtime evaluates: the `Items` (#889) and `lock` (#1031) of containers the Script API can open,
// the `item` of decorated pots for reading (#1033), `LootTable` when a command sets it (#1032), and the name of LOAD structure blocks (#1048).
import type { NbtPathNode } from "../../command/arguments.ts";
import { irTextFormat } from "../../command/ir-codec.ts";
import type { CommandIR, ExecuteStep, ParsedNode } from "../../command/parser.ts";
import type { MappingLookup } from "../../mappings/mappings.ts";
import { nbt, type NbtTag } from "../../nbt/nbt.ts";
import { entityTarget } from "../../runtime/context.ts";
import { invalidCapability, type CapabilityInput, type CapabilityResult } from "../capability.ts";
import { entityNbtForm } from "../entity_nbt/capability.ts";
import { isFrameType } from "../entity/frame.ts";
import { equipmentTargetRejection, targetEntityType, unsupportedEntityPath } from "../entity_nbt/virtual.ts";
import { bannerData } from "../item/banner.ts";
import { componentStackSpec, lossWarnings, type Losses } from "../item/components.ts";
import { loadBlockKeys } from "./load-block.ts";
import { lockRejection } from "./lock.ts";
import { movingBlockKey, movingPistonValues } from "./moving-piston-keys.ts";

/** Item components the host reads back from a Bedrock stack, including the stored Java item_name. */
const readable = new Set(["minecraft:damage", "minecraft:custom_data", "minecraft:custom_model_data", "minecraft:item_name"]);
const writtenBook = "minecraft:written_book_content";
/**
 * Single values of a block root. `is_waxed` belongs to signs, those of moving pistons are only read (#1420), and the rest to
 * LOAD structure blocks. Java saves no `block_state` for a moving piston, but maps test it for `blockState`: it never matches.
 */
const rootKeys = new Set<string>(["x", "y", "z", "is_waxed", "block_state", movingBlockKey, ...movingPistonValues, ...loadBlockKeys]);
/** Keys that commands can write: those of a container, and the name of a LOAD structure block. */
const writableKeys = new Set(["Items", "lock", "name"]);
const stackKeys = new Set(["id", "count", "Slot", "components"]);
const modifications = new Set(["set", "merge", "insert", "prepend", "append"]);
const prefix = "unsupported block NBT: ";

type Access = "read" | "write" | "assign";

function bookFilter(filter: NbtTag | undefined, title = false): string | undefined {
  if (filter?.type !== "compound") return;
  for (const [field, value] of filter.value) {
    if (title ? field !== "raw" : field !== "author" && field !== "title") return `written book field ${field} is not exposed`;
    if (field === "title") {
      const reason = bookFilter(value, true);
      if (reason) return reason;
    }
  }
}

function componentReason(name: string, access: Access, filter?: NbtTag): string | undefined {
  if (name === writtenBook && access === "read") return bookFilter(filter);
  if (!readable.has(name)) return `item component ${name} cannot be read from a Bedrock container`;
}

function componentsFilter(filter: NbtTag | undefined, access: Access): string | undefined {
  if (filter?.type !== "compound") return;
  for (const [name, value] of filter.value) {
    const reason = componentReason(name, access, value);
    if (reason) return reason;
  }
}

function stackFilter(filter: NbtTag, access: Access): string | undefined {
  if (filter.type !== "compound") return;
  for (const key of filter.value.keys()) if (!stackKeys.has(key)) return `item key ${key} is not exposed`;
  return componentsFilter(filter.value.get("components"), access);
}

function rootFilter(filter: NbtTag, access: Access = "read"): string | undefined {
  if (filter.type !== "compound") return;
  for (const [key, value] of filter.value) {
    if (key === "Items") {
      for (const entry of value.type === "list" ? value.value : []) {
        const reason = stackFilter(entry, access);
        if (reason) return reason;
      }
    } else if (key === "item") {
      const reason = stackFilter(value, access);
      if (reason) return reason;
    } else if (key === "blockState") return "blockState is compared only by the name of a block that Bedrock can tell apart, outside macro lines";
    else if (key !== "lock" && !rootKeys.has(key)) return `block key ${key} is not exposed`;
  }
}

/** The part of a path inside one stack. */
function stackPathRejection(parts: readonly NbtPathNode[], access: Access): string | undefined {
  const [key, component] = parts;
  if (key?.kind === "filter") return stackFilter(key.filter, access);
  if (key?.kind !== "key") return;
  if (!stackKeys.has(key.key)) return `item key ${key.key} is not exposed`;
  if (key.key !== "components") return;
  if (component?.kind === "filter") return componentsFilter(component.filter, access);
  // A whole component can be assigned without reading the old one.
  if (component?.kind !== "key" || access === "assign" && parts.length === 2) return;
  if (component.key !== writtenBook || access !== "read") return componentReason(component.key, access);
  const [, , field, child] = parts;
  if (field?.kind === "filter") return bookFilter(field.filter);
  if (field?.kind === "key" && field.key !== "author" && field.key !== "title") return `written book field ${field.key} is not exposed`;
  if (field?.kind === "key" && field.key === "title") {
    if (child?.kind === "filter") return bookFilter(child.filter, true);
    if (child?.kind === "key" && child.key !== "raw") return `written book field title.${child.key} is not exposed`;
  }
}

/** Why the runtime cannot read a block NBT path, or, with `assigned`, replace what it selects. */
export function blockPathRejection(path: readonly NbtPathNode[] | undefined, access: Access = "read"): string | undefined {
  if (!path) return "reading the whole block NBT is not supported";
  let rest = path;
  const root = rest[0];
  if (root?.kind === "filter") {
    const reason = rootFilter(root.filter, access);
    if (reason) return reason;
    rest = rest.slice(1);
    if (!rest.length) return;
  }
  const [first, entry, ...parts] = rest;
  if (first?.kind !== "key") return "the path must start with Items";
  if (first.key === "lock") return;
  if (first.key === "item") return access === "read" ? stackPathRejection(rest.slice(1), access) : "block key item cannot be written";
  if (first.key !== "Items") return rootKeys.has(first.key) && !entry ? undefined : `block key ${first.key} is not exposed`;
  if (entry?.kind === "key") return `Items is a list and has no key ${entry.key}`;
  if (entry?.kind === "filter") {
    const reason = stackFilter(entry.filter, access);
    if (reason) return reason;
  }
  return stackPathRejection(parts, access);
}

type Operation = "get" | "merge" | "remove" | "modify";
export type BlockNbtForm =
  | {status: "runtime"; kind: "read"; target: ParsedNode; path: ParsedNode}
  | {status: "runtime"; kind: "write"; target: ParsedNode; operation: Exclude<Operation, "get">}
  /** `LootTable set value "<table>"`: the runtime fills the container at once (#1032). */
  | {status: "runtime"; kind: "loot"; target: ParsedNode; table: string}
  /** A storage modification whose values come from a block. */
  | {status: "runtime"; kind: "storage"}
  | {status: "unsupported"; reason: string};

/** The `from|string` source of a `data modify`. */
export function modificationSource(nodes: readonly ParsedNode[]): {kind: string; string: boolean; from?: ParsedNode; path?: ParsedNode} | undefined {
  const index = nodes.findIndex((node, i) => i > 3 && node.kind === "literal" && (node.name === "from" || node.name === "string"));
  const kind = nodes[index + 1]?.name;
  if (index < 0 || kind === undefined) return;
  const path = nodes.slice(index + 3).find(node => node.value?.kind === "nbtPath");
  return {kind, string: nodes[index]!.name === "string", ...(nodes[index + 2] && {from: nodes[index + 2]!}), ...(path && {path})};
}

const pathOf = (node: ParsedNode | undefined) => node?.value?.kind === "nbtPath" ? node.value.path : undefined;
const isPosition = (node: ParsedNode | undefined): node is ParsedNode => node?.value?.kind === "coordinates" && node.value.coordinates.length === 3;

/** The table that `LootTable set value "<table>"` names. Every other use of `LootTable` stays unsupported. */
function assignedLootTable(nodes: readonly ParsedNode[], path: readonly NbtPathNode[] | undefined): string | undefined {
  const [key] = path ?? [];
  if (nodes[0]?.name !== "modify" || path?.length !== 1 || key?.kind !== "key" || key.key !== "LootTable" || nodes[4]?.name !== "set" || nodes[5]?.name !== "value") return;
  const value = nodes[6]?.value;
  const id = value?.kind === "nbt" && value.value.type === "string" ? value.value.value : "";
  return /^(?:[a-z0-9_.-]+:|(?=.))[a-z0-9_./-]*$/.test(id) ? id.includes(":") ? id : "minecraft:" + id : undefined;
}

/** Classify `data` commands that read or write block NBT; undefined when no block is involved. */
export function blockNbtForm(ir: CommandIR): BlockNbtForm | undefined {
  const command = ir.command;
  if (command?.name !== "data") return;
  const {nodes} = command;
  const [operation, kind, target, argument, modification, index] = nodes;
  const unsupported = (reason: string): BlockNbtForm => ({status: "unsupported", reason: prefix + reason});
  const source = operation?.name === "modify" ? modificationSource(nodes) : undefined;
  if (kind?.name !== "block" && !(kind?.name === "storage" && source?.kind === "block")) return;

  if (operation?.name === "modify") {
    if (!modifications.has(modification?.name ?? "") || modification?.name === "insert" && index?.value?.kind !== "number" || !pathOf(argument)) {
      return unsupported(`data modify ... ${modification?.name ?? ""} is not supported`);
    }
    if (!source) {
      if (!nodes.some(node => node.kind === "literal" && node.name === "value")) return unsupported("computed values are not supported");
    } else if (source.kind === "block") {
      if (!isPosition(source.from)) return unsupported("missing source position");
      const reason = blockPathRejection(pathOf(source.path));
      if (reason) return unsupported(reason);
    } else if (source.kind === "entity") {
      if (!entityTarget(source.from?.value)) return unsupported("the source entity selector is not supported");
      const path = pathOf(source.path);
      const reason = unsupportedEntityPath(path) ?? equipmentTargetRejection(path, source.from!.value);
      if (reason) return unsupported(reason);
    }
  }
  if (kind.name === "storage") return target?.value?.kind === "resource" ? {status: "runtime", kind: "storage"} : unsupported("missing storage target");
  if (!isPosition(target)) return unsupported("missing block position");

  const path = pathOf(argument);
  if (operation?.name === "get") {
    const reason = blockPathRejection(path);
    return reason ? unsupported(reason) : {status: "runtime", kind: "read", target, path: argument!};
  }
  if (operation?.name === "merge") {
    const value = argument?.value?.kind === "nbt" && argument.value.value.type === "compound" ? argument.value.value : undefined;
    if (!value) return unsupported("invalid merge value");
    const key = [...value.value.keys()].find(name => !writableKeys.has(name));
    if (key !== undefined) return unsupported(`block key ${key} cannot be written`);
    return {status: "runtime", kind: "write", target, operation: "merge"};
  }
  if (operation?.name !== "remove" && operation?.name !== "modify") return unsupported("unknown data operation");
  const table = assignedLootTable(nodes, path);
  if (table !== undefined) return {status: "runtime", kind: "loot", target, table};
  const first = path?.[0];
  if (first?.kind === "key" && !writableKeys.has(first.key)) return unsupported(`block key ${first.key} cannot be written`);
  const reason = blockPathRejection(path, modification?.name === "set" ? "assign" : "write");
  return reason ? unsupported(reason) : {status: "runtime", kind: "write", target, operation: operation.name};
}

export function assessBlockNbt(input: CapabilityInput): CapabilityResult {
  if (input.status === "invalid") return invalidCapability(input);
  const form = blockNbtForm(input.ir);
  return {
    status: form?.status === "runtime" ? "runtime" : "unsupported",
    reason: form?.status === "unsupported" ? form.reason : form ? "virtual block NBT" : "not a block NBT command",
    warnings: [], requiredContext: [],
  };
}

/** `execute if|unless data block`. */
export const isBlockDataStep = (step: ExecuteStep): boolean => (step.kind === "if" || step.kind === "unless")
  && step.nodes[0]?.name === "data" && step.nodes[1]?.name === "block";

/** The NBT pattern of `execute if|unless block <pos> <block>{…}`. */
function blockPredicateNbt(step: ExecuteStep): NbtTag | undefined {
  const value = (step.kind === "if" || step.kind === "unless") && step.nodes[0]?.name === "block" ? step.nodes[2]?.value : undefined;
  return value?.kind === "block" ? value.nbt : undefined;
}

/** Why an execute step needs block NBT that the runtime does not hold. */
export function blockStepRejection(step: ExecuteStep): string | undefined {
  let reason: string | undefined;
  const pattern = blockPredicateNbt(step);
  if (pattern) reason = rootFilter(pattern);
  else if (isBlockDataStep(step)) reason = blockPathRejection(pathOf(step.nodes[3]));
  else if (step.kind === "store" && step.nodes[1]?.name === "block") {
    const path = pathOf(step.nodes[3]), first = path?.[0];
    reason = first?.kind === "key" && first.key === "is_waxed" && path!.length === 1 ? undefined
      : first?.kind === "key" && first.key !== "Items" ? `block key ${first.key} cannot be written` : blockPathRejection(path, "write");
  }
  return reason && prefix + reason;
}

/** Why `function … with block <pos> <path>` cannot read its arguments. Without a path the host passes the keys it exposes. */
export function functionBlockArgumentRejection(command: CommandIR["command"]): string | undefined {
  const [, mode, type, , path] = command?.name === "function" ? command.nodes : [];
  const reason = mode?.name === "with" && type?.name === "block" && path ? blockPathRejection(pathOf(path)) : undefined;
  return reason && prefix + reason;
}

/** `if|unless block` that names what a piston moves: the host places blocks to compare it (#1420). */
function comparesMovingBlock(step: ExecuteStep): boolean {
  const pattern = blockPredicateNbt(step);
  return pattern?.type === "compound" && pattern.value.has(movingBlockKey);
}

/** Block NBT reads and writes use the Script API in the writable phase, after preceding delegated commands. */
export function blockNbtNeedsWritablePhase(ir: CommandIR): boolean {
  return blockNbtForm(ir)?.status === "runtime" || ir.context.some(step => isBlockDataStep(step) || comparesMovingBlock(step));
}

type Check = {mappings: MappingLookup; json: boolean; losses?: Losses};

/** The components of one stack. A component written on its own does not say which item receives it. */
function literalSpec(tag: NbtTag, json: boolean, blocks: (id: string) => readonly string[] | undefined, losses?: Losses): ReturnType<typeof componentStackSpec> | undefined {
  const id = tag.type === "compound" ? tag.value.get("id") : undefined, components = tag.type === "compound" ? tag.value.get("components") : undefined;
  if (components?.type !== "compound") return;
  // Signed books need their own item. Enchanted books take every enchantment.
  const book = [...components.value.keys()].some(name => name === writtenBook || "minecraft:" + name === writtenBook);
  const item = id?.type === "string" ? id.value : book ? writtenBook.replace("_content", "") : "minecraft:enchanted_book";
  return componentStackSpec(item.includes(":") ? item : "minecraft:" + item, components, json, blocks, losses);
}

function literalId(tag: NbtTag | undefined, {mappings}: Check): string | undefined {
  if (tag?.type !== "string") return;
  const id = tag.value.includes(":") ? tag.value : "minecraft:" + tag.value;
  if (!mappings.scriptItem(id) && bannerData(id) === undefined) return `no unambiguous Bedrock item mapping for ${id}`;
}

function literalStack(tag: NbtTag, check: Check): string | undefined {
  if (tag.type !== "compound") return;
  const id = tag.value.get("id");
  // The 1.20.5 normalization leaves stacks it cannot convert in the old form.
  const legacyCount = tag.value.get("Count")?.value;
  if (legacyCount !== undefined && tag.value.has("tag")) return "the legacy item tag needs a conversion to item components";
  if (typeof legacyCount === "number" && legacyCount <= 0) return "a legacy stack without items is not supported";
  const reason = literalId(id, check);
  if (reason) return reason;
  const spec = literalSpec(tag, check.json, block => check.mappings.placementRows(block).map(row => row.bedrock.id), check.losses);
  return typeof spec === "string" ? spec : undefined;
}

/** The part of a path after a leading filter of the root. */
const belowRoot = (path: readonly NbtPathNode[]) => path[0]?.kind === "filter" ? path.slice(1) : path;

/** A lock written whole, merged or by its first key. The runtime checks other writes when it knows the result. */
function literalLock(path: readonly NbtPathNode[] | undefined, value: NbtTag, {json, mappings}: Check): string | undefined {
  if (!path) return value.type === "compound" ? lockRejection(value.value.get("lock"), json, mappings) : undefined;
  const [root, field, ...rest] = belowRoot(path);
  if (root?.kind !== "key" || root.key !== "lock" || rest.length) return;
  if (!field) return lockRejection(value, json, mappings);
  return field.kind === "key" ? lockRejection(nbt.compound({[field.key]: value}), json, mappings) : undefined;
}

const literalStacks = (tag: NbtTag | undefined, check: Check): string | undefined =>
  (tag?.type === "list" ? tag.value : []).map(entry => literalStack(entry, check)).find(reason => reason);

function pathIds(path: readonly NbtPathNode[] | undefined, check: Check): string | undefined {
  for (const node of path ?? []) {
    if (node.kind !== "filter" || node.filter.type !== "compound") continue;
    const items = node.filter.value.get("Items"), item = node.filter.value.get("item");
    const reason = literalId(node.filter.value.get("id"), check) ?? literalStacks(items, check) ?? (item && literalStack(item, check));
    if (reason) return reason;
  }
}

/** Why an `Items` list written in a command cannot be represented. */
export const literalItemsRejection = (items: NbtTag | undefined, mappings: MappingLookup, json: boolean, losses?: Losses): string | undefined =>
  literalStacks(items, {mappings, json, ...(losses && {losses})});

/** The same for the `Item` of an entity (#1353). */
function writtenItem(nodes: readonly ParsedNode[], value: NbtTag): NbtTag[] {
  const path = pathOf(nodes[3]);
  if (!path) return value.type === "compound" && value.value.has("Item") ? [value.value.get("Item")!] : [];
  const [root, key, component, ...rest] = path;
  if (root?.kind !== "key" || root.key !== "Item" || rest.length && !(component?.kind === "key" && component.key === "minecraft:lore")) return [];
  if (!key) return [value];
  if (key.kind !== "key") return [];
  if (!component) return [nbt.compound({[key.key]: value})];
  if (key.key !== "components" || component.kind !== "key") return [];
  const element = rest.length || ["append", "prepend", "insert"].includes(nodes[4]?.name ?? "");
  return [nbt.compound({components: nbt.compound({[component.key]: element ? nbt.list(value.type, [value]) : value})})];
}

/** Whether a line writes a literal into the `Item` of an entity. */
const writesItem = (ir: CommandIR): boolean => {
  const form = ir.command?.nodes[1]?.name === "entity" ? entityNbtForm(ir) : undefined;
  return form?.status === "runtime" && "write" in form && form.write !== "remove";
};

/** `blockItemValueRejection` for the `Item` of an entity. */
export function entityItemValueRejection(ir: CommandIR, mappings: MappingLookup): string | undefined {
  if (ir.command?.run) return entityItemValueRejection(ir.command.run, mappings);
  if (ir.command?.name !== "data" || !writesItem(ir)) return;
  const reason = writtenStacks(ir.command).map(stack => literalStack(stack, {mappings, json: irTextFormat(ir) === "json"})).find(value => value);
  return reason && `unsupported entity NBT: ${reason}`;
}

/** The stacks, or the parts of one stack, that a `data merge|modify block` writes as a literal. */
function writtenStacks(command: CommandIR["command"]): NbtTag[] {
  const {nodes} = command!, literal = nodes.find(node => node.value?.kind === "nbt")?.value;
  if (nodes[1]?.name === "entity" && literal?.kind === "nbt") return writtenItem(nodes, literal.value);
  if (nodes[1]?.name !== "block" || literal?.kind !== "nbt") return [];
  const path = pathOf(nodes[3]), value = literal.value;
  const entries = (tag: NbtTag | undefined) => tag?.type === "list" ? tag.value : [];
  if (!path) return value.type === "compound" ? entries(value.value.get("Items")) : [];
  const first = belowRoot(path)[0], [, , key, component] = path;
  if (first?.kind === "key" && first.key === "lock") return [];
  if (path.length === 1) return nodes[4]?.name === "set" ? entries(value) : [value];
  if (path.length === 2) return [value];
  if (key?.kind !== "key") return [];
  if (path.length === 3) return [nbt.compound({[key.key]: value})];
  return key.key === "components" && component?.kind === "key" && path.length === 4
    ? [nbt.compound({components: nbt.compound({[component.key]: value})})] : [];
}

/** What a supported `data merge|modify block` loses of the items written in it, as `itemCommandWarnings` (#1059). */
export function blockItemWarnings(ir: CommandIR): string[] {
  const form = blockNbtForm(ir);
  if (form ? form.status !== "runtime" || form.kind !== "write" : ir.command?.name !== "data" || !writesItem(ir)) return [];
  const {nodes} = ir.command!, type = nodes[1]?.name === "entity" ? targetEntityType(nodes[2]?.value) : undefined;
  // The converter makes a structure for a whole stack that a command sets (#1417).
  const framed = type !== undefined && isFrameType(type) && nodes[4]?.name === "set" && pathOf(nodes[3])?.length === 1;
  const losses: Losses = {looks: [], effects: [], framed};
  const literal = ir.command!.nodes.find(node => node.value?.kind === "nbt")?.value;
  const blocks = literal?.kind === "nbt" ? literal.bedrockBlocks : undefined;
  for (const stack of writtenStacks(ir.command)) literalSpec(stack, irTextFormat(ir) === "json", id => blocks?.[id], losses);
  return lossWarnings(losses);
}

/**
 * Why the item IDs and components written in a line cannot be represented. Only for lines without macro holes, whose
 * stand-in values would be judged here as if the map had written them.
 */
export function blockItemValueRejection(ir: CommandIR, mappings: MappingLookup): string | undefined {
  const check: Check = {mappings, json: irTextFormat(ir) === "json"};
  const reasons = ir.context.filter(isBlockDataStep).map(step => pathIds(pathOf(step.nodes[3]), check));
  for (const step of ir.context) {
    const pattern = blockPredicateNbt(step);
    if (pattern?.type !== "compound") continue;
    const item = pattern.value.get("item");
    reasons.push(literalStacks(pattern.value.get("Items"), check), item && literalStack(item, check));
  }
  const command = ir.command;
  if (command?.run) reasons.push(blockItemValueRejection(command.run, mappings)?.slice(prefix.length));
  if (command && blockNbtForm(ir)?.status === "runtime") {
    const {nodes} = command;
    if (nodes[1]?.name === "block") reasons.push(pathIds(pathOf(nodes[3]), check));
    const source = modificationSource(nodes);
    if (source?.kind === "block") reasons.push(pathIds(pathOf(source.path), check));
    const literal = nodes.find(node => node.value?.kind === "nbt")?.value;
    if (nodes[1]?.name === "block" && literal?.kind === "nbt") {
      reasons.push(literalLock(pathOf(nodes[3]), literal.value, check), ...writtenStacks(command).map(stack => literalStack(stack, check)));
    }
  }
  const reason = reasons.find(value => value);
  return reason && prefix + reason;
}
