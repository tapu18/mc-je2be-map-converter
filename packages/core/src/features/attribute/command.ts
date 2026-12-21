import type { CommandIR } from "../../command/parser.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { entityTarget, type ExecutionContext } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { invalidCapability, type CapabilityInput, type CapabilityResult } from "../capability.ts";
import { selectOne } from "../entity/rotate.ts";
import { attributeLoss, type AttributeChange } from "./loss.ts";
import { attributeId, attributeOperations, attributeValue, defaultBase, hasAttributes, spawnBase, type AttributeId, type AttributeModifier, type AttributeRecord } from "./value.ts";

type Action =
  | {kind: "get" | "baseGet"; scale: number}
  | {kind: "baseSet"; value: number}
  | {kind: "baseReset"}
  | {kind: "add"; id: string; modifier: AttributeModifier}
  | {kind: "remove"; id: string}
  | {kind: "modifierGet"; id: string; scale: number};
type Line = {target: NonNullable<ReturnType<typeof entityTarget>>; attribute: AttributeId; action: Action};

/** The parts of a line, or why the runtime cannot run it. */
function readLine({command}: CommandIR): Line | string {
  if (command?.name !== "attribute") return "not an attribute command";
  const value = (name: string) => command.nodes.find(node => node.kind === "argument" && node.name === name)?.value;
  const number = (name: string) => { const found = value(name); return found?.kind === "number" ? found.value : undefined; };
  const target = entityTarget(value("target")), named = value("attribute");
  if (!target) return "unsupported selector";
  const attribute = named?.kind === "resource" ? attributeId(named.id) : undefined;
  if (!attribute) return `unknown attribute ${named?.kind === "resource" ? named.id : ""}`;
  const literals = command.nodes.filter(node => node.kind === "literal").map(node => node.name);
  const modifier = value("id"), id = modifier?.kind === "resource" ? modifier.id : undefined;
  const scale = number("scale") ?? 1, amount = number("value");
  const line = (action: Action): Line => ({target, attribute, action});
  const [first, second, third] = literals;
  if (first === "get") return line({kind: "get", scale});
  if (first === "base" && second === "get") return line({kind: "baseGet", scale});
  if (first === "base" && second === "reset") return line({kind: "baseReset"});
  if (first === "base" && second === "set" && amount !== undefined) return line({kind: "baseSet", value: amount});
  if (first === "modifier" && id !== undefined) {
    const operation = attributeOperations.find(name => name === third);
    if (second === "add" && amount !== undefined && operation) return line({kind: "add", id, modifier: {amount, operation}});
    if (second === "remove") return line({kind: "remove", id});
    if (second === "value" && third === "get") return line({kind: "modifierGet", id, scale});
  }
  return "unsupported attribute form";
}

const fail = (error: string): ExecutionResult => ({success: false, error});
const done: ExecutionResult = {success: true, result: 1};
/** Java casts the scaled double to an int, which stops at the ends of the range. */
const scaled = (value: number, scale: number): ExecutionResult => {
  const product = value * scale;
  return {success: true, result: Number.isNaN(product) ? 0 : Math.max(-2147483648, Math.min(2147483647, Math.trunc(product))) || 0};
};
const changeOf = (action: Action): AttributeChange | undefined =>
  action.kind === "baseSet" ? {base: action.value} : action.kind === "add" ? action.modifier : undefined;

/**
 * `attribute` (#961). BE has no such command: the runtime computes every value as Java does, and the host keeps what
 * commands changed on the entity and applies the attributes that BE can show. Measured on Java 26.3 and BDS:
 * docs/findings/05-コマンドの意味の違い/961-attribute.md.
 */
export const attributeRuntime = {
  assess(input: CapabilityInput): CapabilityResult {
    if (input.status === "invalid") return invalidCapability(input);
    const line = readLine(input.ir);
    if (typeof line === "string") return {status: "unsupported", reason: line, warnings: [], requiredContext: []};
    const change = changeOf(line.action), loss = change && attributeLoss(line.attribute, change);
    return {status: "runtime", reason: "attribute", warnings: loss ? [loss] : [], requiredContext: []};
  },
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext): ExecutionResult {
    const line = readLine(ir);
    if (typeof line === "string") return fail(line);
    const {readEntityAttributes: read, writeEntityAttribute: write} = state.host ?? {};
    if (!read || !write) return fail("unsupported attribute: host cannot keep attributes");
    const entity = selectOne(state, context, line.target);
    if ("success" in entity) return entity;
    const {attribute, action} = line, {id, type} = entity;
    if (!hasAttributes(type)) return fail("not a living entity");
    const fallback = defaultBase(type, attribute);
    if (fallback === undefined) return fail("the entity has no such attribute");
    const held = read(id);
    if (!held) return fail("entity is unavailable");
    const record = held.attributes[attribute];
    const spawned = spawnBase(type, attribute, held.nativeMaxHealth)!;
    const base = record?.base ?? spawned;
    const save = (next: AttributeRecord) => write(id, attribute, next.base === undefined && !next.modifiers ? undefined : next);
    switch (action.kind) {
      case "get": return scaled(attributeValue(attribute, base, record?.modifiers, held.ambient(attribute)), action.scale);
      case "baseGet": return scaled(base, action.scale);
      case "baseSet": return saved(save({...record, base: action.value}));
      case "baseReset": {
        const {base: _, ...rest} = record ?? {};
        return saved(save(fallback === spawned ? rest : {...rest, base: fallback}));
      }
    }
    const own = record?.modifiers && Object.hasOwn(record.modifiers, action.id) ? record.modifiers[action.id] : undefined;
    const ambient = held.ambient(attribute);
    const present = own ?? (Object.hasOwn(ambient, action.id) ? ambient[action.id] : undefined);
    if (action.kind === "add") {
      return present ? fail("the modifier is already present") : saved(save({...record, modifiers: {...record?.modifiers, [action.id]: action.modifier}}));
    }
    if (!present) return fail("the attribute has no such modifier");
    if (action.kind === "modifierGet") return scaled(present.amount, action.scale);
    // The game puts the modifiers of effects and equipment back; the runtime cannot take them away.
    if (!own) return fail("unsupported attribute: the modifier belongs to an effect or equipment");
    const {[action.id]: _, ...rest} = record!.modifiers!;
    const {modifiers: __, ...kept} = record!;
    return saved(save(Object.keys(rest).length ? {...kept, modifiers: rest} : kept));
  },
};
const saved = (written: ExecutionResult): ExecutionResult => written.success ? done : written;
