import { isDisplayType } from "../entity/display-schema.ts";
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";
import { invalidCapability } from "../capability.ts";
import { entityTarget } from "../../runtime/context.ts";
import { itemPathKey, unsupportedEntityPath, unsupportedEntityWrite, unsupportedItemTarget } from "./virtual.ts";
import { legacyEquipmentSlots } from "./equipment.ts";

/** Where an entity is read in a `data` command: the target of `data get entity`, or the `from entity` source of a storage modification. */
export interface EntityNbtRead { kind: "get" | "storage"; target: ParsedNode; path?: ParsedNode }

export type EntityNbtForm =
  | {status: "runtime"; read: EntityNbtRead}
  | {status: "runtime"; write: "set" | "merge" | "remove"; target: ParsedNode}
  | {status: "unsupported"; reason: string};

const modifications = ["set", "merge", "insert", "prepend", "append"];
const text = (ir: CommandIR, node?: ParsedNode) => node ? ir.source.slice(node.start, node.end) : "";

/** Classify `data` commands that touch entity NBT; undefined when no entity is involved. */
export function entityNbtForm(ir: CommandIR): EntityNbtForm | undefined {
  const command = ir.command;
  // Block targets own their entity sources (#889).
  if (command?.name !== "data" || command.nodes[1]?.name === "block") return;
  const nodes = command.nodes;
  const op = nodes[0]?.name ?? "";
  const unsupported = (reason: string): EntityNbtForm => ({status: "unsupported", reason});
  const readable = (kind: EntityNbtRead["kind"], target: ParsedNode | undefined, path: ParsedNode | undefined): EntityNbtForm => {
    if (!target || !entityTarget(target.value)) return unsupported(`entity selector ${text(ir, target)} is not supported`);
    const nbtPath = path?.value?.kind === "nbtPath" ? path.value.path : undefined;
    const reason = unsupportedItemTarget(nbtPath, target.value) ?? unsupportedEntityPath(nbtPath, text(ir, path));
    return reason ? unsupported(reason) : {status: "runtime", read: {kind, target, ...(path ? {path} : {})}};
  };
  if (nodes[1]?.name === "entity") {
    if (op === "get") return readable("get", nodes[2], nodes[3]);
    const target = nodes[2];
    if (!target || !entityTarget(target.value)) return unsupported(`entity selector ${text(ir, target)} is not supported`);
    if (op === "merge" && nodes[3]?.value?.kind === "nbt" && nodes[3].value.value.type === "compound") {
      if (nodes[3].value.value.value.size > 1 && [...nodes[3].value.value.value.keys()].some(key => itemPathKey([{kind: "key", key}]))) {
        return unsupported("mixed-field item merges cannot be applied atomically");
      }
      for (const key of nodes[3].value.value.value.keys()) {
        const reason = unsupportedEntityWrite([{kind: "key", key}]);
        if (reason) return unsupported(reason.startsWith(`${key}:`) ? reason : `${key}: ${reason}`);
      }
      return {status: "runtime", write: "merge", target};
    }
    if (op === "remove" && nodes[3]?.value?.kind === "nbtPath") {
      const reason = unsupportedItemTarget(nodes[3].value.path, target.value) ?? unsupportedEntityWrite(nodes[3].value.path, true);
      return reason ? unsupported(reason) : {status: "runtime", write: "remove", target};
    }
    if (op === "modify" && nodes[4]?.name === "set" && nodes[3]?.value?.kind === "nbtPath") {
      const reason = unsupportedItemTarget(nodes[3].value.path, target.value) ?? unsupportedEntityWrite(nodes[3].value.path);
      if (reason) return unsupported(reason);
      if (nodes[5]?.name === "value") return {status: "runtime", write: "set", target};
      if (nodes[5]?.name === "from") {
        if (nodes[6]?.name === "entity") {
          const source = readable("storage", nodes[7], nodes[8]);
          if (source.status === "unsupported") return source;
        } else {
          if (!["storage", "block"].includes(nodes[6]?.name ?? "")) return unsupported("unsupported entity NBT source");
          if (!nodes[8]) return unsupported("a compound source requires a path selecting the supported entity value");
        }
        return {status: "runtime", write: "set", target};
      }
    }
    return unsupported(`writing entity NBT (data ${op} entity) is not supported for this operation or source`);
  }
  const source = nodes.findIndex((node, index) => (node.name === "from" || node.name === "string") && nodes[index + 1]?.name === "entity");
  if (source < 0) return;
  if (nodes[source]!.name === "string") return unsupported("data modify ... string entity is not supported");
  if (op !== "modify" || nodes[1]?.name !== "storage") return unsupported(`copying entity NBT into data ${op} ${nodes[1]?.name ?? ""} is not supported`);
  const operation = nodes[4]?.name ?? "";
  if (!modifications.includes(operation) || nodes[3]?.value?.kind !== "nbtPath" || nodes[2]?.value?.kind !== "resource"
    || (operation === "insert" && nodes[5]?.value?.kind !== "number")) return unsupported(`data modify storage ... ${operation} from entity is not supported`);
  return readable("storage", nodes[source + 2], nodes[source + 3]);
}

export function assessEntityNbt(input: CapabilityInput): CapabilityResult {
  if (input.status === "invalid") return invalidCapability(input);
  const form = entityNbtForm(input.ir);
  if (form?.status === "runtime") return {status: "runtime", reason: "virtual entity NBT", warnings: [], requiredContext: []};
  return {status: "unsupported", reason: form?.reason ?? "not an entity NBT command", warnings: [], requiredContext: []};
}

/** Equipment reads can use native slot probes, which need the same writable phase as NBT writes. */
export function entityNbtNeedsWritablePhase(ir: CommandIR): boolean {
  if (ir.command?.name === "summon" && ir.command.nodes[0]?.value?.kind === "resource" && (["minecraft:marker", "minecraft:interaction"].includes(ir.command.nodes[0].value.id) || isDisplayType(ir.command.nodes[0].value.id))) return true;
  const equipmentRead = (path: ParsedNode | undefined) => {
    const key = path?.value?.kind === "nbtPath" ? itemPathKey(path.value.path) : undefined;
    return key === "equipment" || (key !== undefined && legacyEquipmentSlots.has(key));
  };
  const form = entityNbtForm(ir);
  if (form?.status === "runtime" && ("write" in form || equipmentRead(form.read.path))) return true;
  return ir.context.some(step => (step.kind === "if" || step.kind === "unless")
    && step.nodes[0]?.name === "data" && step.nodes[1]?.name === "entity" && equipmentRead(step.nodes[3]));
}
