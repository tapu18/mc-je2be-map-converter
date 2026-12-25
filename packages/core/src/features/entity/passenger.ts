// A mob that rides a display (#1426). The generated definition of the displays has one seat.
// docs/findings/04-Script-API/1426-display-passenger.md has the measurements.
import type { TextFormat } from "../../command/arguments.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { entitySummonInitial, type SummonInitial } from "./summon.ts";

/** Java types that Bedrock seats on a display and carries with it (passengers.servers.test.ts). */
export const passengerTypes: ReadonlySet<string> = new Set(`
  allay armadillo armor_stand axolotl bat bee blaze bogged breeze camel camel_husk cat cave_spider chicken copper_golem cow creeper
  dolphin donkey drowned endermite evoker fox frog ghast glow_squid goat guardian happy_ghast hoglin horse husk iron_golem llama
  magma_cube mooshroom mule nautilus ocelot panda parched parrot phantom pig piglin piglin_brute pillager polar_bear rabbit
  ravager sheep shulker silverfish skeleton skeleton_horse slime sniffer snow_golem spider squid stray strider sulfur_cube tadpole
  trader_llama turtle vex villager vindicator wandering_trader witch wither_skeleton wolf zoglin zombie zombie_horse
  zombie_nautilus zombie_villager zombified_piglin
`.trim().split(/\s+/).map(id => `minecraft:${id}`));

const namespaced = (id: string) => id.includes(":") ? id : `minecraft:${id}`;

/** The only passenger of a saved or summoned display, or why it cannot ride. Undefined without a passenger. */
export function displayPassengerTag(passengers: NbtTag | undefined): {type: string; source: NbtCompound} | {reason: string} | undefined {
  if (!passengers) return;
  if (passengers.type !== "list") return {reason: "expected a list of entities"};
  if (!passengers.value.length) return;
  const [source] = passengers.value;
  if (passengers.value.length > 1) return {reason: "a display carries one passenger"};
  const id = source?.type === "compound" ? source.value.get("id") : undefined;
  if (source?.type !== "compound" || id?.type !== "string") return {reason: "the passenger has no id"};
  const own = source.value.get("Passengers"), type = namespaced(id.value);
  if (own?.type === "list" && own.value.length) return {reason: "passengers of a passenger are not carried"};
  if (!passengerTypes.has(type)) return {reason: `Bedrock cannot seat ${type} on a display`};
  return {type, source};
}

/** The passenger of a display summon, with what the runtime leaves out of it. */
export function displayPassenger(initial: NbtCompound, textFormat?: TextFormat): {passenger?: SummonInitial; warnings: string[]} {
  const found = displayPassengerTag(initial.value.get("Passengers"));
  if (!found) return {warnings: []};
  const omitted = (reason: string) => ({warnings: [`summon NBT 未対応キー: Passengers (${reason})`]});
  if ("reason" in found) return omitted(found.reason);
  const source = nbt.compound(new Map([...found.source.value].filter(([key]) => !["id", "Pos", "Passengers"].includes(key))));
  const prepared = entitySummonInitial(found.type, source, textFormat);
  if ("error" in prepared) return omitted(prepared.error);
  const {warnings, ...passenger} = prepared;
  return {passenger, warnings: warnings.map(warning => warning.replace(/キー: /, "キー: Passengers[0]."))};
}
