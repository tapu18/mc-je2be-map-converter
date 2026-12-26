import { irTextFormat } from "../../command/ir-codec.ts";
import { isMannequinPose, mannequinEquipment, mannequinJavaType } from "../entity/mannequin.ts";
import { displayValueRejection } from "../entity/display.ts";
import { isDisplayField, isDisplayType } from "../entity/display-schema.ts";
import type { ArgumentValue } from "../../command/arguments.ts";
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";
import { invalidCapability } from "../capability.ts";
import type { NbtCompound, NbtTag } from "../../nbt/nbt.ts";
import { blockPathRejection } from "../block_nbt/capability.ts";
import { entityTarget } from "../../runtime/context.ts";
import { isListEditable } from "./fields.ts";
import { selfTypeAfter } from "../../runtime/self-type.ts";
import { equipmentTargetRejection, isSettledItemKey, itemPathKey, itemType, targetEntityType, unsupportedEntityCondition, unsupportedEntityPath, unsupportedEntityWrite } from "./virtual.ts";
import { legacyEquipmentSlots, legacyFallDistance, legacyItemFields, probedEquipmentTypes } from "./equipment.ts";

/** Where an entity is read in a `data` command: the target of `data get entity`, or the `from entity` source of a storage modification. */
export interface EntityNbtRead { kind: "get" | "storage"; target: ParsedNode; path?: ParsedNode }

export type EntityNbtForm =
  | {status: "runtime"; read: EntityNbtRead}
  /** `modify` names the operation in the command; `merge` is `data merge entity`. */
  | {status: "runtime"; write: "modify" | "merge" | "remove"; target: ParsedNode}
  | {status: "unsupported"; reason: string};

const modifications = ["set", "merge", "insert", "prepend", "append"];
const text = (ir: CommandIR, node?: ParsedNode) => node ? ir.source.slice(node.start, node.end) : "";

/** The Java type of a target, as far as this level of the line says. */
const typeOf = (ir: CommandIR, target: ParsedNode): string | undefined =>
  targetEntityType(target.value, ir.context.reduce<string | undefined>((self, step) => selfTypeAfter(step, self), undefined));

/** Why a compound cannot be merged into the root of an entity of `type`. Only a dropped item takes its stack with other fields (#1497). */
export function rootMergeRejection(value: NbtCompound, type?: string): string | undefined {
  const keys = [...value.value.keys()].filter(key => !isSettledItemKey(type, key));
  if (type !== itemType && keys.length > 1 && keys.some(key => itemPathKey([{kind: "key", key}]))) {
    if (!(keys.length === 2 && keys.includes("pose") && keys.includes("equipment"))) return "mixed-field item merges cannot be applied atomically";
  }
  for (const key of keys) {
    const reason = unsupportedEntityWrite([{kind: "key", key}]);
    const name = key === legacyFallDistance ? "FallDistance" : key;
    if (reason) return reason.startsWith(`${name}:`) ? reason : `${name}: ${reason}`;
  }
}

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
    if (!path && typeOf(ir, target) === itemType) return {status: "runtime", read: {kind, target}};
    const reason = unsupportedEntityPath(nbtPath, text(ir, path)) ?? equipmentTargetRejection(nbtPath, target.value);
    return reason ? unsupported(reason) : {status: "runtime", read: {kind, target, ...(path ? {path} : {})}};
  };
  if (nodes[1]?.name === "entity") {
    if (op === "get") return readable("get", nodes[2], nodes[3]);
    const target = nodes[2];
    if (!target || !entityTarget(target.value)) return unsupported(`entity selector ${text(ir, target)} is not supported`);
    if (op === "merge" && nodes[3]?.value?.kind === "nbt" && nodes[3].value.value.type === "compound") {
      const reason = rootMergeRejection(nodes[3].value.value, typeOf(ir, target));
      return reason ? unsupported(reason) : {status: "runtime", write: "merge", target};
    }
    if (op === "remove" && nodes[3]?.value?.kind === "nbtPath") {
      const reason = unsupportedEntityWrite(nodes[3].value.path, true);
      return reason ? unsupported(reason) : {status: "runtime", write: "remove", target};
    }
    const operation = nodes[4]?.name ?? "";
    if (op === "modify" && modifications.includes(operation) && nodes[3]?.value?.kind === "nbtPath" && (operation !== "insert" || nodes[5]?.value?.kind === "number")) {
      const path = nodes[3].value.path, first = path[0];
      const literal = nodes.find(node => node.value?.kind === "nbt")?.value;
      const root = first?.kind === "filter" && first.compound && path.length === 1;
      if (root) {
        // `data modify entity @s {…} merge value {…}` merges into the root when the filter matches.
        if (operation !== "merge") return unsupported(`data modify ... ${operation} cannot replace an entity's whole NBT`);
        const reason = unsupportedEntityCondition(path)
          ?? (literal?.kind === "nbt" && literal.value.type === "compound" ? rootMergeRejection(literal.value, typeOf(ir, target)) : undefined);
        if (reason) return unsupported(reason);
      } else {
        const from = nodes.some((node, index) => index > 3 && node.kind === "literal" && node.name === "from");
        const reason = unsupportedEntityWrite(path, false, from && operation === "set");
        if (reason) return unsupported(reason);
      }
      if (root || operation === "set" || first?.kind === "key" && (first.key === "Item" || isListEditable(first.key))) {
        const source = nodes[operation === "insert" ? 6 : 5]?.name, at = operation === "insert" ? 7 : 6;
        if (source === "value" && literal) return {status: "runtime", write: "modify", target};
        if (source === "from" || source === "string") {
          if (nodes[at]?.name === "entity") {
            const read = readable("storage", nodes[at + 1], nodes[at + 2]);
            if (read.status === "unsupported") return read;
          } else {
            if (!["storage", "block"].includes(nodes[at]?.name ?? "")) return unsupported("unsupported entity NBT source");
            const sourcePath = nodes[at + 2]?.value;
            if (sourcePath?.kind !== "nbtPath") return unsupported("a compound source requires a path selecting the supported entity value");
            const reason = nodes[at]!.name === "block" ? blockPathRejection(sourcePath.path) : undefined;
            if (reason) return unsupported(`block source: ${reason}`);
          }
          return {status: "runtime", write: "modify", target};
        }
      }
    }
    return unsupported(`writing entity NBT (data ${op} entity) is not supported for this operation or source`);
  }
  const source = nodes.findIndex((node, index) => (node.name === "from" || node.name === "string") && nodes[index + 1]?.name === "entity");
  if (source < 0) return;
  if (op !== "modify" || nodes[1]?.name !== "storage") return unsupported(`copying entity NBT into data ${op} ${nodes[1]?.name ?? ""} is not supported`);
  const operation = nodes[4]?.name ?? "";
  if (!modifications.includes(operation) || nodes[3]?.value?.kind !== "nbtPath" || nodes[2]?.value?.kind !== "resource"
    || (operation === "insert" && nodes[5]?.value?.kind !== "number")) return unsupported(`data modify storage ... ${operation} from entity is not supported`);
  return readable("storage", nodes[source + 2], nodes[source + 3]);
}

/** Why the runtime cannot put a value written in the command into the hands or armor of a mob (`writeEquipment` in the host, #1571). */
function equipmentValueRejection(field: string, value: NbtTag, type: string | undefined): string | undefined {
  const name = [...legacyItemFields].find(([, internal]) => internal === field)?.[0] ?? field;
  if (type && !probedEquipmentTypes.has(type)) return `${name}: the runtime has no slots to write on ${type}`;
  const stacks = (value.type === "list" ? value.value : [value]).filter(stack => stack.type === "compound" && stack.value.size);
  if (stacks.length > 1) return `${name}: only one slot can change in a command; write each slot with its own data modify`;
  const [stack] = stacks;
  if (stack?.type === "compound" && ["tag", "components"].some(key => stack.value.has(key))) return `${name}: only the id and count of a stack can be written`;
}

/** A value written in the command that no display and no hand or armor slot can hold. Macro lines have stand-ins there, so they fail when they run. */
function literalRejection(ir: CommandIR): string | undefined {
  const form = entityNbtForm(ir);
  if (ir.macro || form?.status !== "runtime" || !("write" in form) || form.write === "remove") return;
  const {nodes} = ir.command!, value = nodes.find(node => node.value?.kind === "nbt")?.value;
  if (value?.kind !== "nbt") return;
  const path = form.write === "modify" && nodes[3]?.value?.kind === "nbtPath" ? nodes[3].value.path : [];
  const key = path[0]?.kind === "key" ? path[0].key : undefined;
  const entries: [string, NbtTag][] = key === undefined ? value.value.type === "compound" ? [...value.value.value] : []
    : (path.length === 1 || path.length === 2 && legacyEquipmentSlots.has(key)) && nodes[4]?.name === "set" ? [[key, value.value]] : [];
  for (const [name, tag] of entries) {
    const reason = legacyEquipmentSlots.has(name) ? equipmentValueRejection(name, tag, typeOf(ir, form.target))
      : isDisplayField(name) && displayValueRejection(name, tag, irTextFormat(ir));
    if (reason) return reason;
  }
}

/** Why the runtime cannot evaluate a line's entity NBT, including the values written in it. */
export function entityNbtProblem(ir: CommandIR): string | undefined {
  const form = entityNbtForm(ir);
  return form?.status === "unsupported" ? form.reason : literalRejection(ir);
}

/** Only apply mannequin-specific diagnostics when the command establishes the entity type. */
function targetsMannequin(ir: CommandIR, target: ArgumentValue | undefined): boolean {
  if (target?.kind !== "selector") return false;
  const type = target.selector.arguments.find(argument => argument.key === "type" && !argument.negated);
  if (type) return type.value.kind === "resource" && !type.value.tag && type.value.id === mannequinJavaType;
  if (target.selector.variable !== "s") return false;
  const executor = [...ir.context].reverse().find(step => step.kind === "as" || step.kind === "on" || step.kind === "summon");
  const source = executor?.nodes[0]?.value;
  return executor?.kind === "as" && source?.kind === "selector" && source.selector.arguments.some(argument =>
    argument.key === "type" && !argument.negated && argument.value.kind === "resource" && !argument.value.tag && argument.value.id === mannequinJavaType);
}

export function assessEntityNbt(input: CapabilityInput): CapabilityResult {
  if (input.status === "invalid") return invalidCapability(input);
  const form = entityNbtForm(input.ir);
  const problem = entityNbtProblem(input.ir);
  if (form?.status === "runtime" && !problem) {
    const warnings: string[] = [];
    const literal = input.ir.command?.nodes[3]?.value;
    if ("write" in form && form.write === "merge" && literal?.kind === "nbt" && literal.value.type === "compound"
      && targetsMannequin(input.ir, form.target.value)) {
      const pose = literal.value.value.get("pose");
      if (pose && (input.ir.macro || !isMannequinPose(pose.value))) warnings.push("mannequin pose: only standing and crouching are supported; other poses use standing");
      for (const {field, reason} of mannequinEquipment(literal.value.value.get("equipment")).issues) {
        warnings.push(`mannequin ${field}: ${reason}`);
      }
    }
    return {status: "runtime", reason: "virtual entity NBT", warnings, requiredContext: []};
  }
  return {status: "unsupported", reason: problem ?? "not an entity NBT command", warnings: [], requiredContext: []};
}

/** Equipment reads can use native slot probes, and a UUID is assigned when it is first read. Both need the writable phase of NBT writes. */
export function entityNbtNeedsWritablePhase(ir: CommandIR): boolean {
  if (ir.command?.name === "summon" && ir.command.nodes[0]?.value?.kind === "resource" && (["minecraft:marker", "minecraft:interaction"].includes(ir.command.nodes[0].value.id) || isDisplayType(ir.command.nodes[0].value.id))) return true;
  const writingRead = (path: ParsedNode | undefined) => {
    const parts = path?.value?.kind === "nbtPath" ? path.value.path : [];
    const root = parts[0]?.kind === "filter" ? parts[0].filter : undefined;
    if (root?.type === "compound" && (root.value.has("UUID") || root.value.has("Owner"))) return true;
    const rest = root ? parts.slice(1) : parts, first = rest[0];
    if (first?.kind === "key" && ["UUID", "Owner"].includes(first.key)) return true;
    const key = itemPathKey(rest);
    return key === "equipment" || (key !== undefined && legacyEquipmentSlots.has(key));
  };
  const form = entityNbtForm(ir);
  if (form?.status === "runtime" && ("write" in form || !form.read.path || writingRead(form.read.path))) return true;
  return ir.context.some(step => (step.kind === "if" || step.kind === "unless")
    && step.nodes[0]?.name === "data" && step.nodes[1]?.name === "entity" && writingRead(step.nodes[3]));
}
