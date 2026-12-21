import { attributeRanges, typeDefaults } from "./defaults.ts";

export type AttributeId = keyof typeof attributeRanges;
export const attributeOperations = ["add_value", "add_multiplied_base", "add_multiplied_total"] as const;
export type AttributeOperation = typeof attributeOperations[number];
export interface AttributeModifier { amount: number; operation: AttributeOperation }
/** What commands changed of one attribute. Without `base` the type's default applies. */
export interface AttributeRecord { base?: number; modifiers?: Readonly<Record<string, AttributeModifier>> }
/** The changed attributes of one entity, by their IDs without `minecraft:`. */
export type EntityAttributes = Partial<Record<AttributeId, AttributeRecord>>;
/** Modifiers by ID that the game itself holds on an entity: those of effects, sprinting and equipment. */
export type AttributeModifiers = Readonly<Record<string, AttributeModifier>>;

const plain = (id: string) => id.replace(/^minecraft:/, "");
export function attributeId(id: string): AttributeId | undefined {
  const name = plain(id);
  return Object.hasOwn(attributeRanges, name) ? name as AttributeId : undefined;
}

/** The base `attribute … base reset` restores for a Java entity type; undefined when the type has no such attribute. */
export function defaultBase(type: string, id: AttributeId): number | undefined {
  const name = plain(type);
  if (!Object.hasOwn(typeDefaults, name)) return;
  const own = typeDefaults[name]![id];
  if (own !== undefined) return own ?? undefined;
  const range = attributeRanges[id];
  return "common" in range ? range.base : undefined;
}
export const hasAttributes = (type: string): boolean => Object.hasOwn(typeDefaults, plain(type));

/** Types whose spawned base always differs from the default that `base reset` restores. */
const spawnBases: Readonly<Record<string, Partial<Record<AttributeId, number>>>> = {
  sulfur_cube: {max_health: 8, movement_speed: 0.4000000059604645},
  wither_skeleton: {attack_damage: 4},
};
/** Types that draw their maximum health, or take it from their size. Their Bedrock entity's own maximum stands for it. */
const drawnHealth = new Set(["horse", "donkey", "mule", "llama", "trader_llama", "slime", "magma_cube"]);

/** The base of an entity no command changed. `nativeMaxHealth` is the Bedrock entity's own maximum. */
export function spawnBase(type: string, id: AttributeId, nativeMaxHealth?: number): number | undefined {
  const name = plain(type);
  if (id === "max_health" && nativeMaxHealth !== undefined && drawnHealth.has(name)) return nativeMaxHealth;
  return spawnBases[name]?.[id] ?? defaultBase(name, id);
}

/** Java's value: the sum, then the share of that sum, then each factor, kept within the attribute's range. */
export function attributeValue(id: AttributeId, base: number, ...sources: (AttributeModifiers | undefined)[]): number {
  const modifiers = sources.flatMap(source => source ? Object.values(source) : []);
  const amounts = (operation: AttributeOperation) => modifiers.filter(modifier => modifier.operation === operation).map(({amount}) => amount);
  const sum = amounts("add_value").reduce((total, amount) => total + amount, base);
  const shared = amounts("add_multiplied_base").reduce((total, amount) => total + sum * amount, sum);
  const value = amounts("add_multiplied_total").reduce((total, amount) => total * (1 + amount), shared);
  const {min, max} = attributeRanges[id];
  return Number.isNaN(value) ? min : Math.max(min, Math.min(max, value));
}

const float = Math.fround;
type EffectModifier = {effect: string; attribute: AttributeId; id: string; amount: number; operation: AttributeOperation};
const effect = (name: string, attribute: AttributeId, amount: number, operation: AttributeOperation = "add_value"): EffectModifier =>
  ({effect: `minecraft:${name}`, attribute, id: `minecraft:effect.${name}`, amount: float(amount), operation});
/** The modifiers of Java's effects that BE also has. The amount counts once per level. */
export const effectModifiers: readonly EffectModifier[] = [
  effect("speed", "movement_speed", 0.2, "add_multiplied_total"), effect("slowness", "movement_speed", -0.15, "add_multiplied_total"),
  effect("haste", "attack_speed", 0.1, "add_multiplied_total"), effect("mining_fatigue", "attack_speed", -0.1, "add_multiplied_total"),
  effect("strength", "attack_damage", 3), effect("weakness", "attack_damage", -4),
  effect("health_boost", "max_health", 4), effect("absorption", "max_absorption", 4), effect("jump_boost", "safe_fall_distance", 1),
];
export const sprintingModifier: AttributeModifiers = {"minecraft:sprinting": {amount: float(0.3), operation: "add_multiplied_total"}};
/** Longer reach of players in creative mode. */
export const creativeModifiers: Partial<Record<AttributeId, AttributeModifiers>> = {
  block_interaction_range: {"minecraft:creative_mode_block_range": {amount: 0.5, operation: "add_value"}},
  entity_interaction_range: {"minecraft:creative_mode_entity_range": {amount: 2, operation: "add_value"}},
};

/** The share of a hit that armor lets through, before enchantments. Java and Bedrock use the same formula (poc/attribute). */
export const armorFactor = (damage: number, armor: number, toughness: number): number =>
  1 - Math.max(armor / 5, Math.min(20, armor - damage / (2 + toughness / 4))) / 25;

/** The damage before armor of a hit that Bedrock reports after armor. */
export function damageBeforeArmor(reduced: number, armor: number, toughness: number): number {
  if (armor <= 0 || reduced <= 0) return reduced;
  // The reduced damage grows with the damage, so the interval halves onto it.
  let low = reduced, high = reduced * 5 + 1;
  for (let i = 0; i < 50; i++) {
    const middle = (low + high) / 2;
    if (middle * armorFactor(middle, armor, toughness) < reduced) low = middle;
    else high = middle;
  }
  return high;
}
