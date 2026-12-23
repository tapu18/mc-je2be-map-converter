import { isDisplayType, displayTypes } from "../features/entity/display-schema.ts";
import { frameTypes, isFrameType } from "../features/entity/frame.ts";
import { mannequinJavaType, mannequinType } from "../features/entity/mannequin.ts";
// BDS 1.26.63.1 のコマンド引数で受理された ID（rewrite.servers.test.ts）。
const ENTITY_TYPES = new Set(`
  allay area_effect_cloud armadillo armor_stand arrow axolotl bat bee blaze boat bogged breeze camel
  camel_husk cat cave_spider chest_boat chest_minecart chicken cod command_block_minecart copper_golem cow
  creaking creeper cushion dolphin donkey dragon_fireball drowned egg elder_guardian ender_dragon
  ender_pearl enderman endermite falling_block fireball fox frog ghast glow_squid goat guardian
  happy_ghast hoglin hopper_minecart horse husk iron_golem item leash_knot lightning_bolt
  lingering_potion llama llama_spit magma_cube minecart mooshroom mule nautilus ocelot
  ominous_item_spawner painting panda parched parrot phantom pig piglin piglin_brute pillager player
  polar_bear pufferfish rabbit ravager salmon sheep shulker shulker_bullet silverfish skeleton
  skeleton_horse slime small_fireball sniffer snow_golem snowball spider splash_potion squid stray
  strider sulfur_cube tadpole tnt tnt_minecart trader_llama turtle vex villager vindicator wandering_trader
  warden witch wither wither_skeleton wither_skull wolf zoglin zombie zombie_horse zombie_nautilus zombie_villager
`.trim().split(/\s+/));

const ENTITY_ALIASES = new Map([
  ["breeze_wind_charge", "breeze_wind_charge_projectile"],
  ["end_crystal", "ender_crystal"],
  ["evoker", "evocation_illager"],
  ["evoker_fangs", "evocation_fang"],
  ["experience_bottle", "xp_bottle"],
  ["experience_orb", "xp_orb"],
  ["eye_of_ender", "eye_of_ender_signal"],
  ["firework_rocket", "fireworks_rocket"],
  ["fishing_bobber", "fishing_hook"],
  ["trident", "thrown_trident"],
  ["tropical_fish", "tropicalfish"],
  ["wind_charge", "wind_charge_projectile"],
  ["zombified_piglin", "zombie_pigman"],
]);

export function bedrockEntityType(javaId: string): string | undefined {
  if (javaId === mannequinJavaType) return mannequinType;
  if (isDisplayType(javaId)) return javaId.replace("minecraft:", "je2be:");
  if (javaId === "minecraft:interaction") return "je2be:interaction";
  if (javaId === "minecraft:marker") return "je2be:marker";
  if (isFrameType(javaId)) return javaId.replace("minecraft:", "je2be:");
  if (!javaId.startsWith("minecraft:")) return undefined;
  const id = javaId.slice("minecraft:".length);
  return ENTITY_ALIASES.get(id) ?? (ENTITY_TYPES.has(id) ? id : undefined);
}

const JAVA_ENTITY_IDS = new Map([
  ...displayTypes.map(kind => [`je2be:${kind}`, `minecraft:${kind}`] as const),
  [mannequinType, mannequinJavaType],
  ["je2be:marker", "minecraft:marker"],
  ...frameTypes.map(type => [type.replace("minecraft:", "je2be:"), type] as const),
  ["je2be:interaction", "minecraft:interaction"],
  ...Array.from(ENTITY_ALIASES, ([java, bedrock]) => [`minecraft:${bedrock}`, `minecraft:${java}`] as const),
  ["minecraft:villager_v2", "minecraft:villager"],
  ["minecraft:zombie_villager_v2", "minecraft:zombie_villager"],
]);

/** The Script API reports Bedrock identifiers; selectors in runtime IR use Java identifiers. */
export function javaEntityType(bedrockId: string): string {
  return JAVA_ENTITY_IDS.get(bedrockId) ?? bedrockId;
}
