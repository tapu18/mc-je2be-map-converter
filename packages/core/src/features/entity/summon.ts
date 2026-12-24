import { isMannequinInitialKey, mannequinJavaType } from "./mannequin.ts";
import { summonedBabyChance } from "./babies.ts";
import { isDisplayType } from "./display-schema.ts";
import { irTextFormat } from "../../command/ir-codec.ts";
import { initialEntityKeys, initialStateWarning, prepareEntityInitialState, type EntityInitialState } from "./initial-state.ts";
import { bedrockEntityType } from "../../command/bedrock-command-ids.ts";
import type { CommandIR } from "../../command/parser.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { resolvePosition, type ExecutionContext, type Rotation } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { UNSUMMONABLE } from "./rewrite.ts";
import { isSpecialSummon, prepareSpecialSummon, type SpecialSummon } from "./special-summon.ts";
import type { TextFormat } from "../../command/arguments.ts";
import { nbt, type NbtTag } from "../../nbt/nbt.ts";

/** `natural` is a summon without NBT, for which Java also chooses what NBT leaves at its default. */
export interface SummonInitial { type: string; tags: string[]; rotation: Rotation; state: EntityInitialState; natural?: true; /** How to create a type that Bedrock's `summon` refuses. */ special?: SpecialSummon }

/** Why Bedrock has nothing to summon for a type. */
export const noBedrockSummon = (type: string): string =>
  `BE に対応のない召喚エンティティ ${type}`;

/** Why a summon without NBT is left to the runtime although Bedrock's own command accepts the type. */
export function runtimeSummonReason(type: string): string | undefined {
  if (summonedBabyChance.has(type)) return "BE では幼体が無作為に混ざる種類の summon はランタイムで扱う";
  if (type === "minecraft:wandering_trader") return "BE では連れのラマが付く行商人の summon はランタイムで扱う";
}

/** Java has one type per wood. Bedrock's summon always makes an oak one. */
export function summonBoat(javaId: string): {type: string; oak: boolean} | undefined {
  const [, wood, chest, kind] = /^minecraft:([a-z_]+?)_(chest_)?(boat|raft)$/.exec(javaId) ?? [];
  if (!wood || (kind === "raft") !== (wood === "bamboo")) return;
  return {type: chest ? "chest_boat" : "boat", oak: wood === "oak"};
}
export const boatWarning = "ボートの木の種類は再現せず、オークのボートになる";
export const boatApproximation = `summon NBT 近似キー: id (${boatWarning})`;
/** The NBT of a summon that cannot be read: the command fails. The converter has a report rule for the list (#1301). */
export const summonShapeErrors = {
  compound: "summon NBT must be a compound",
  tags: "summon Tags requires nonempty strings shorter than 256 characters",
  rotation: "summon Rotation requires two finite numbers",
} as const;
export type PreparedSummon = SummonInitial & {warnings: string[]};
export function summonInitial(ir: CommandIR): PreparedSummon | {error: string} | undefined {
  if (ir.command?.name !== "summon") return;
  const nodes = ir.command.nodes;
  const entity = nodes[0]?.value;
  const initial = nodes.find(node => node.value?.kind === "nbt")?.value;
  if (entity?.kind !== "resource" || isDisplayType(entity.id) || ["minecraft:marker", "minecraft:interaction"].includes(entity.id)) return;
  // Without NBT, Bedrock's own command does unless it adds babies (#1029) or a trader's llamas (#1305) that Java does not.
  if (initial?.kind !== "nbt" && !isSpecialSummon(entity.id) && !runtimeSummonReason(entity.id)) return;
  const prepared = entitySummonInitial(entity.id, initial?.kind === "nbt" ? initial.value : nbt.compound({}), irTextFormat(ir), ir);
  return "error" in prepared || initial?.kind === "nbt" ? prepared : {...prepared, natural: true};
}

/** The initial state of one entity from its NBT. `ir` is the command that summons it, unless it is a passenger (#1426). */
export function entitySummonInitial(id: string, source: NbtTag, textFormat?: TextFormat, ir?: CommandIR): PreparedSummon | {error: string} {
  const other = isSpecialSummon(id);
  const boat = summonBoat(id);
  const type = boat?.type ?? bedrockEntityType(id);
  if (!type || UNSUMMONABLE.has(id) && !other) return {error: noBedrockSummon(id)};
  if (source.type !== "compound") return {error: summonShapeErrors.compound};
  const tags = source.value.get("Tags");
  const rotation = source.value.get("Rotation");
  if (tags && (tags.type !== "list" || tags.value.some(tag => tag.type !== "string" || !tag.value.length || tag.value.length >= 256))) {
    return {error: summonShapeErrors.tags};
  }
  if (rotation && (rotation.type !== "list" || rotation.value.length !== 2
    || rotation.value.some(tag => !["float", "double", "int", "short", "byte"].includes(tag.type) || !Number.isFinite(tag.value)))) {
    return {error: summonShapeErrors.rotation};
  }
  const own = other ? prepareSpecialSummon(ir, id, source) : undefined;
  if (own && "error" in own) return own;
  const shared = own ? nbt.compound(Object.fromEntries([...source.value].filter(([key]) => !own.handled.has(key)))) : source;
  const prepared = prepareEntityInitialState(id, shared, textFormat);
  return {type, state: prepared.state, tags: tags?.type === "list" ? [...new Set(tags.value.map(tag => String(tag.value)))] : [],
    rotation: rotation?.type === "list" ? rotation.value.map(tag => Number(tag.value)) as Rotation : [0, 0],
    ...(own && {special: own.special}),
    warnings: [...own?.warnings ?? [], ...(boat && !boat.oak ? [boatApproximation] : []), ...prepared.issues.map(initialStateWarning), ...[...shared.value.keys()].filter(key => key !== "Tags" && key !== "Rotation" && !Object.hasOwn(initialEntityKeys, key) && !(id === mannequinJavaType && isMannequinInitialKey(key)))
      .map(key => `summon NBT 未対応キー: ${key} (no initial-state mapping)`)]};
}

export const summonRuntime = {
  assess(input: CapabilityInput): CapabilityResult {
    const initial = input.status === "parsed" ? summonInitial(input.ir) : undefined;
    return {status: initial && !("error" in initial) ? "runtime" : "unsupported",
      reason: initial && "error" in initial ? initial.error : "summon initial entity state", warnings: initial && !("error" in initial) ? initial.warnings : [], requiredContext: []};
  },
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext): ExecutionResult {
    const initial = summonInitial(ir);
    if (!initial || "error" in initial) return {success: false, error: initial?.error ?? "unsupported summon"};
    const position = ir.command!.nodes.find(node => node.value?.kind === "coordinates");
    return state.host?.summonEntity?.(context.dimension, position ? resolvePosition(position, ir.source, context, state.host) : context.position, initial)
      ?? {success: false, error: "summon host is unavailable"};
  },
};
