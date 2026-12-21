// Types that Bedrock's `summon` and `spawnEntity` refuse, but that the runtime can create another way (#964, poc/summon-types):
// dropped items with `spawnItem`, paintings and a few others from a structure file with one entity.
import { irTextFormat } from "../../command/ir-codec.ts";
import type { CommandIR } from "../../command/parser.ts";
import { buildMcstructure } from "../../bedrock/mcstructure.ts";
import type { MappingLookup } from "../../mappings/mappings.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import type { Position } from "../../runtime/context.ts";
import { bedrockEffect } from "../effect/ids.ts";
import { updateEntityField, type EntityField, type EntityFieldUpdate } from "../entity_nbt/fields.ts";
import { componentStackSpec, lossWarnings, type Losses, type StackSpec } from "../item/components.ts";
import { paintingSize, paintingStructures, type PaintingFacing } from "./painting.ts";

export interface CloudEffect { type: string; amplifier: number; duration: number; showParticles: boolean }
/** Java's fields of an area effect cloud. Times are ticks; a `duration` of -1 never ends. */
export interface CloudState {
  age: number; duration: number; wait: number; radius: number; radiusPerTick: number; radiusOnUse: number; durationOnUse: number; reapply: number;
  effects: CloudEffect[];
}
type Kind = {kind: "item"; /** Java accepts an item without a stack, but it never appears. */ stack?: StackSpec; fields: EntityFieldUpdate} | {kind: "painting"; variant: string; facing: PaintingFacing}
  | {kind: "cloud"; cloud: CloudState} | {kind: "projectile"};
export type SpecialSummon = Kind & {motion?: Position; noGravity?: boolean};
export interface PreparedSpecial {
  special: SpecialSummon;
  /** Keys that this module read. The caller judges the others. */
  handled: ReadonlySet<string>;
  warnings: string[];
}

const item = "minecraft:item", painting = "minecraft:painting", cloud = "minecraft:area_effect_cloud";
/** Bedrock IDs by Java ID of the types placed from the structure of `summonStructureId`. */
const structureTypes = new Map([[cloud, "area_effect_cloud"], ["minecraft:trident", "thrown_trident"], ["minecraft:shulker_bullet", "shulker_bullet"]]);
export const isSpecialSummon = (type: string): boolean => type === item || type === painting || structureTypes.has(type);

const approximated = (key: string, reason: string) => `summon NBT 近似キー: ${key} (${reason})`;
const omitted = (key: string, reason: string) => `summon NBT 未対応キー: ${key} (${reason})`;
const numeric = (tag: NbtTag | undefined): number | undefined => typeof tag?.value === "number" && Number.isFinite(tag.value) ? tag.value : undefined;
const namespaced = (id: string) => id.includes(":") ? id : "minecraft:" + id;
/** SNBT represents mixed-type list elements as anonymous wrappers. */
const unwrap = (tag: NbtTag): NbtTag => tag.type === "compound" && tag.value.size === 1 ? tag.value.get("") ?? tag : tag;

/** Java's initial motion, whose components beyond 10 become 0. */
function motionOf(tag: NbtTag | undefined): Position | undefined {
  if (tag?.type !== "list" || tag.value.length !== 3) return;
  const values = tag.value.map(part => numeric(unwrap(part)));
  return values.every(value => value !== undefined) ? values.map(value => Math.abs(value) > 10 ? 0 : value) as Position : undefined;
}

/** The dropped stack. Components that Bedrock cannot hold are left out: maps use the item as a projectile or a marker. */
function itemStack(tag: NbtTag | undefined, json: boolean, blocks: (id: string) => readonly string[] | undefined, warnings: string[]): StackSpec | string | undefined {
  const id = tag?.type === "compound" ? tag.value.get("id") : undefined;
  if (tag?.type !== "compound" || id?.type !== "string") return;
  const java = namespaced(id.value), count = numeric(tag.value.get("count") ?? tag.value.get("Count")) ?? 1;
  if (java === "minecraft:air" || count < 1) return;
  if (tag.value.has("tag")) warnings.push(omitted("Item.tag", "1.20.4 以前のアイテムの NBT は変換しない"));
  const components = tag.value.get("components"), kept = nbt.compound({});
  for (const [name, value] of components?.type === "compound" ? components.value : []) {
    if (typeof componentStackSpec(java, nbt.compound({[name]: value}), json, blocks) === "string") warnings.push(omitted(`Item.components.${name}`, "このコンポーネントを省いて召喚する"));
    else kept.value.set(name, value);
  }
  const losses: Losses = {looks: [], effects: []};
  const stack = componentStackSpec(java, kept, json, blocks, losses);
  if (typeof stack === "string") return stack;
  for (const loss of lossWarnings(losses)) warnings.push(approximated("Item", loss));
  return {...stack, amount: Math.trunc(count)};
}

function cloudEffects(contents: NbtTag | undefined, warnings: string[]): CloudEffect[] {
  if (!contents) return [];
  if (contents.type !== "compound") {
    warnings.push(omitted("potion_contents", "ポーションの種類が持つ効果は付けない"));
    return [];
  }
  for (const key of contents.value.keys()) {
    if (key === "potion") warnings.push(omitted("potion_contents.potion", "ポーションの種類が持つ効果は付けない"));
    else if (key !== "custom_effects") warnings.push(omitted(`potion_contents.${key}`, "雲の見た目は再現しない"));
  }
  const list = contents.value.get("custom_effects");
  return (list?.type === "list" ? list.value : []).flatMap(entry => {
    const get = (key: string) => entry.type === "compound" ? entry.value.get(key) : undefined;
    const id = get("id"), type = id?.type === "string" ? bedrockEffect(namespaced(id.value)) : undefined;
    if (!type) {
      warnings.push(omitted("potion_contents.custom_effects", `BE にない効果 ${id?.type === "string" ? id.value : "(id なし)"}`));
      return [];
    }
    // Java reads the amplifier as an unsigned byte.
    return [{type, amplifier: (numeric(get("amplifier")) ?? 0) & 255, duration: Math.trunc(numeric(get("duration")) ?? 0), showParticles: numeric(get("show_particles")) !== 0}];
  });
}

const cloudKeys = {Age: "age", Duration: "duration", WaitTime: "wait", Radius: "radius", RadiusPerTick: "radiusPerTick", RadiusOnUse: "radiusOnUse",
  DurationOnUse: "durationOnUse", ReapplicationDelay: "reapply"} as const;
const itemFields: EntityField[] = ["PickupDelay", "Age", "Owner", "Thrower"];

/** What to create for a type of `isSpecialSummon`, or why Bedrock cannot. `execute summon` has no `ir` of a `summon`. */
export function prepareSpecialSummon(ir: CommandIR | undefined, type: string, source: NbtCompound): PreparedSpecial | {error: string} {
  const {value} = source, warnings: string[] = [], handled = new Set<string>();
  const take = (key: string) => { handled.add(key); return value.get(key); };
  const done = (kind: Kind, moves = true): PreparedSpecial => {
    // `Health` would reach the shared table, which these types have no component for.
    if (value.has("Health")) { handled.add("Health"); warnings.push(omitted("Health", "Bedrock はこの種類の体力を公開していない")); }
    if (value.has("PersistenceRequired")) { handled.add("PersistenceRequired"); }
    if (!moves) return {special: kind, handled, warnings};
    const motion = motionOf(take("Motion")), noGravity = Boolean(numeric(take("NoGravity")));
    return {special: {...kind, ...(motion && {motion}), ...(noGravity && {noGravity})}, handled, warnings};
  };
  if (type === item) {
    // Java runs the command as an item without a stack, which Bedrock cannot hold.
    if (!ir) return {error: "BE で召喚できない種類"};
    const json = irTextFormat(ir) === "json";
    const node = ir.command?.nodes.find(node => node.value?.kind === "nbt")?.value;
    const blocks = node?.kind === "nbt" ? node.bedrockBlocks : undefined;
    const stack = itemStack(take("Item"), json, id => blocks?.[id], warnings);
    if (typeof stack === "string") return {error: stack};
    // Java's own default is 0; Bedrock has another delay that scripts cannot read.
    const fields: EntityFieldUpdate = {pickupDelay: 0};
    for (const key of itemFields) {
      const tag = take(key);
      if (!tag) continue;
      const result = updateEntityField(fields, key, {path: [{kind: "key", key}], value: tag}, undefined, false, irTextFormat(ir), type);
      if (typeof result === "string") warnings.push(omitted(key, result));
    }
    return done({kind: "item", ...(stack && {stack}), fields});
  }
  if (type === painting) {
    const wanted = take("variant"), facing = numeric(take("facing")) ?? 0;
    // Java puts the painting where the command says, whatever the NBT says.
    for (const key of ["block_pos", "TileX", "TileY", "TileZ", "Motion", "NoGravity", "Rotation"]) handled.add(key);
    const variant = wanted?.type === "string" ? namespaced(wanted.value) : "minecraft:alban";
    if (!paintingSize(variant)) return {error: `summon painting: BE にない絵柄 ${variant}`};
    if (![0, 1, 2, 3].includes(facing)) return {error: `summon painting: facing ${facing} は 0〜3 ではない`};
    return done({kind: "painting", variant, facing: facing as PaintingFacing}, false);
  }
  if (type === cloud) {
    const state: CloudState = {age: 0, duration: -1, wait: 20, radius: 3, radiusPerTick: 0, radiusOnUse: 0, durationOnUse: 0, reapply: 20, effects: cloudEffects(take("potion_contents"), warnings)};
    for (const [key, field] of Object.entries(cloudKeys)) state[field] = numeric(take(key)) ?? state[field];
    if (state.radius !== 3) warnings.push(approximated("Radius", "効果の範囲だけに使い、雲の見た目の大きさは変えない"));
    for (const key of ["Motion", "NoGravity"]) handled.add(key);
    return done({kind: "cloud", cloud: state}, false);
  }
  return done({kind: "projectile"});
}

/** Why the item of a `summon item` has no Bedrock counterpart. */
export function summonItemRejection(ir: CommandIR, mappings: MappingLookup | undefined): string | undefined {
  const entity = ir.command?.nodes[0]?.value, node = ir.command?.nodes.find(node => node.value?.kind === "nbt")?.value;
  if (!mappings || ir.command?.name !== "summon" || entity?.kind !== "resource" || entity.id !== item || node?.kind !== "nbt" || node.value.type !== "compound") return;
  const stack = node.value.value.get("Item"), id = stack?.type === "compound" ? stack.value.get("id") : undefined;
  if (id?.type !== "string") return;
  const java = namespaced(id.value);
  if (!mappings.scriptItem(java === "minecraft:written_book" ? "minecraft:writable_book" : java)) return `Script API で一意に扱える BE のアイテム ID がない: ${java}`;
}

// ---- Structure files ----

export const summonStructureId = (bedrockType: string): string => `je2be:summon_${bedrockType}`;
function summonStructure(type: string): Uint8Array {
  const floats = (values: number[]) => nbt.list("float", values.map(nbt.float));
  return buildMcstructure({size: [1, 1, 1], blocks: [], fillAir: false, entities: [nbt.compound({
    identifier: nbt.string("minecraft:" + type), Pos: floats([0.5, 0.5, 0.5]), Rotation: floats([0, 0]), Motion: floats([0, 0, 0]),
    Tags: nbt.list("string", []), definitions: nbt.list("string", []), UniqueID: {type: "long", value: -4294967296n}, internalComponents: nbt.compound({}),
    // Without these Bedrock removes a cloud after 2 ticks. The runtime ends it.
    ...(type === "area_effect_cloud" && {InitialRadius: nbt.float(3), Radius: nbt.float(3), Duration: nbt.int(2147483647)}),
  })]});
}

/** The structures that the `summon` commands in a text of commands need. A macro hole can name any type. */
export function summonStructures(text: string): [string, Uint8Array][] {
  const names = new Set(Array.from(text.matchAll(/\bsummon\s+(?:minecraft:)?([a-z_]+|\$\()/g), match => match[1]!));
  const needs = (id: string) => names.has("$(") || names.has(id.slice("minecraft:".length));
  return [...needs(painting) ? paintingStructures() : [], ...[...structureTypes].flatMap(([java, type]) => needs(java) ? [[summonStructureId(type), summonStructure(type)] as [string, Uint8Array]] : [])];
}
