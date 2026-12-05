// 保存エンティティの Health が既定のままかを判定する（#665）。
// Java の生き物は満タンでも Health を必ず保存するため、既定値まで BE に設定・警告すると警告が大量に出る。
import { child, type NbtCompound, type NbtTag } from "@je2be/core";

/**
 * Java 26.3 で召喚した直後の Health（実測、packages/bridge/src/java-default-health.servers.test.ts）。
 * 召喚ごとに値が変わる種類（slime・magma_cube は大きさで変わる）は載せない。それらは max_health を属性として保存する。
 */
export const JAVA_DEFAULT_HEALTH: Readonly<Record<string, number>> = {
  allay: 20, armadillo: 12, armor_stand: 20, axolotl: 14, bat: 6, bee: 10, blaze: 20, bogged: 16, breeze: 30,
  camel: 32, camel_husk: 32, cat: 10, cave_spider: 12, chicken: 4, cod: 3, copper_golem: 12, cow: 10, creaking: 1,
  creeper: 20, dolphin: 10, donkey: 53, drowned: 20, elder_guardian: 80, ender_dragon: 200, enderman: 40, endermite: 8,
  evoker: 24, fox: 10, frog: 10, ghast: 10, giant: 100, glow_squid: 10, goat: 10, guardian: 30, happy_ghast: 20,
  hoglin: 40, horse: 53, husk: 20, illusioner: 32, iron_golem: 100, llama: 53, mannequin: 20, mooshroom: 10, mule: 53,
  nautilus: 15, ocelot: 10, panda: 20, parched: 16, parrot: 6, phantom: 20, pig: 10, piglin: 16, piglin_brute: 50,
  pillager: 24, polar_bear: 30, pufferfish: 3, rabbit: 3, ravager: 100, salmon: 3, sheep: 8, shulker: 30,
  silverfish: 8, skeleton: 20, skeleton_horse: 15, sniffer: 14, snow_golem: 4, spider: 16, squid: 10, stray: 20,
  strider: 20, sulfur_cube: 8, tadpole: 6, trader_llama: 53, tropical_fish: 3, turtle: 30, vex: 14, villager: 20,
  vindicator: 24, wandering_trader: 20, warden: 500, witch: 26, wither: 300, wither_skeleton: 20, wolf: 8, zoglin: 40,
  zombie: 20, zombie_horse: 25, zombie_nautilus: 15, zombie_villager: 20, zombified_piglin: 20
};

const number = (tag: NbtTag | undefined): number | undefined => tag && typeof tag.value === "number" && Number.isFinite(tag.value) ? tag.value : undefined;

/** 保存された最大体力の基礎値。属性に max_health がなければ undefined、修飾子があるか読めなければ NaN（判定しない）。 */
function savedMaxHealth(entity: NbtCompound): number | undefined {
  const attributes = child(entity, "attributes") ?? child(entity, "Attributes");
  if (attributes?.type !== "list") return undefined;
  for (const attribute of attributes.value) {
    if (attribute.type !== "compound") continue;
    const id = child(attribute, "id") ?? child(attribute, "Name");
    if (id?.type !== "string" || !/^(minecraft:)?(generic\.)?max_health$/.test(id.value)) continue;
    const modifiers = child(attribute, "modifiers") ?? child(attribute, "Modifiers");
    if (modifiers?.type === "list" && modifiers.value.length > 0) return NaN;
    return number(child(attribute, "base") ?? child(attribute, "Base")) ?? NaN;
  }
  return undefined;
}

/**
 * Health が満タン（既定）のままか。基準は保存された max_health 属性の基礎値、なければ召喚直後の値の表。
 * 満タンなら体力を設定せず BE の既定に任せる（最大体力が BE と違う種類でも、BE 側も満タンになる）。
 * 古い版で最大体力が今と違った種類は、満タンでも既定でないと判定し、近似の警告を残す側に倒れる。
 */
export function hasDefaultHealth(type: string, entity: NbtCompound): boolean {
  const health = number(child(entity, "Health"));
  if (health === undefined || health <= 0) return false;
  const max = savedMaxHealth(entity) ?? JAVA_DEFAULT_HEALTH[type.replace(/^minecraft:/, "")];
  // Java は読み込み時に Health を最大体力までに抑えるため、最大体力以上は満タンとみなす。
  return max !== undefined && !Number.isNaN(max) && health >= Math.fround(max);
}
