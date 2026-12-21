import type { EntityInitialState } from "./initial-state.ts";

// Java chooses a baby at random only when `summon` has no NBT, and only for a few types; Bedrock does so for most
// types that have babies, whatever spawns them (#1029, poc/baby-spawn).

const ids = (names: string) => names.trim().split(/\s+/).map(id => `minecraft:${id}`);
/** Types whose babies count `Age` up to 0 and which Bedrock can spawn as babies. */
const aged = new Set(ids(`armadillo axolotl bee camel cat chicken cow dolphin donkey fox glow_squid goat happy_ghast hoglin horse llama
  mooshroom mule nautilus ocelot panda pig polar_bear rabbit sheep skeleton_horse sniffer squid strider sulfur_cube trader_llama
  turtle villager wolf zombie_horse`));
/** Types that keep `IsBaby` instead and never grow up. */
const flagged = new Set(ids("drowned husk piglin zoglin zombie zombie_villager zombified_piglin"));
/** Bedrock has no baby wandering trader, and a Java tadpole counts its `Age` up to the frog. */
const ageless = new Set(ids("tadpole wandering_trader"));

/**
 * The chance of a baby from Java's `summon` without NBT, for the types where Bedrock's own differs. The zombies are not
 * here: both editions give about 5%. Bedrock never spawns a baby axolotl by itself.
 */
export const summonedBabyChance: ReadonlyMap<string, number> = new Map([
  ...[...aged].filter(id => id !== "minecraft:axolotl").map(id => [id, 0] as const),
  ...ids("hoglin piglin zoglin").map(id => [id, 0.2] as const),
]);

export type BabyField = {state: Pick<EntityInitialState, "age" | "baby">} | {reason: string};
/** The state an `Age` or `IsBaby` tag gives a new entity. Java ignores either on other types. */
export function babyField(type: string, field: "Age" | "IsBaby", value: unknown): BabyField {
  const number = typeof value === "number" || typeof value === "bigint" ? Math.floor(Number(value)) | 0 : 0;
  if (field === "IsBaby") return {state: number && flagged.has(type) ? {baby: true} : {}};
  if (number && ageless.has(type)) return {reason: "Age: Bedrock cannot give this type an age"};
  return {state: number && aged.has(type) ? {age: number} : {}};
}
export const startsAsBaby = (state: EntityInitialState): boolean => state.baby ?? (state.age ?? 0) < 0;

/** What Java's `summon` without NBT decides, or undefined when Bedrock's own choice already matches. */
export function naturalBabyState(type: string, random: () => number): EntityInitialState | undefined {
  const chance = summonedBabyChance.get(type);
  if (chance === undefined) return;
  if (random() >= chance) return {};
  return aged.has(type) ? {age: -24000} : {baby: true};
}
