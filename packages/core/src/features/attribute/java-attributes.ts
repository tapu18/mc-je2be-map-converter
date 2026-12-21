// Java 26.3 の属性の値域と、エンティティ種別ごとの保有・基礎値（#1197）。
// 「生成部分」の印より下は packages/bridge/src/java-attributes.servers.test.ts が実サーバーで測って書く。手で直さない。
// ID は minecraft: を省く。

/** 属性の計算結果（attribute get）が収まる範囲 */
export interface JavaAttributeRange { readonly min: number; readonly max: number }

/** 召喚直後の基礎値。 */
export interface JavaSpawnBase {
  /** NBT を付けて召喚したとき（出現時の初期化なし）の値。Size などの NBT は与えていない */
  readonly nbt: number;
  /**
   * NBT なしの召喚の値。決まった値にならないものは理由を書く。
   * random: 個体ごとの抽選、size: 大きさ（Size）、age: 子どもかどうか。
   */
  readonly natural: number | "random" | "size" | "age";
}

const plain = (id: string): string => id.replace(/^minecraft:/, "");

/** 種別が持つ属性と既定の基礎値（base reset で戻る値）。属性を持たない種別は undefined。 */
export function javaDefaultAttributes(entityType: string): Readonly<Record<string, number>> | undefined {
  const type = plain(entityType);
  return Object.hasOwn(BY_TYPE, type) ? { ...LIVING, ...BY_TYPE[type] } : undefined;
}

/** 既定の基礎値。種別がその属性を持たなければ undefined（attribute コマンドは失敗する）。 */
export function javaDefaultAttribute(entityType: string, attribute: string): number | undefined {
  const type = plain(entityType), name = plain(attribute);
  if (!Object.hasOwn(BY_TYPE, type)) return undefined;
  const own = BY_TYPE[type]!;
  return Object.hasOwn(own, name) ? own[name] : Object.hasOwn(LIVING, name) ? LIVING[name] : undefined;
}

// ---- 生成部分 ----

/** 属性の値域。基礎値は範囲外のまま保存され、計算後の値（attribute get）だけがこの範囲に収まる。 */
export const JAVA_ATTRIBUTES = {
  air_drag_modifier: { min: 0, max: 2048 },
  armor: { min: 0, max: 30 },
  armor_toughness: { min: 0, max: 20 },
  attack_damage: { min: 0, max: 2048 },
  attack_knockback: { min: 0, max: 5 },
  attack_speed: { min: 0, max: 1024 },
  below_name_distance: { min: 0, max: 512 },
  block_break_speed: { min: 0, max: 1024 },
  block_interaction_range: { min: 0, max: 64 },
  bounciness: { min: 0, max: 1 },
  burning_time: { min: 0, max: 1024 },
  camera_distance: { min: 0, max: 32 },
  entity_interaction_range: { min: 0, max: 64 },
  explosion_knockback_resistance: { min: 0, max: 1 },
  fall_damage_multiplier: { min: 0, max: 100 },
  flying_speed: { min: 0, max: 1024 },
  follow_range: { min: 0, max: 2048 },
  friction_modifier: { min: 0, max: 2048 },
  gravity: { min: -1, max: 1 },
  jump_strength: { min: 0, max: 32 },
  knockback_resistance: { min: -2, max: 1 },
  luck: { min: -1024, max: 1024 },
  max_absorption: { min: 0, max: 2048 },
  max_health: { min: 1, max: 1024 },
  mining_efficiency: { min: 0, max: 1024 },
  movement_efficiency: { min: 0, max: 1 },
  movement_speed: { min: 0, max: 1024 },
  name_tag_distance: { min: 0, max: 512 },
  oxygen_bonus: { min: 0, max: 1024 },
  safe_fall_distance: { min: -1024, max: 1024 },
  scale: { min: 0.0625, max: 16 },
  sneaking_speed: { min: 0, max: 1 },
  spawn_reinforcements: { min: 0, max: 1 },
  step_height: { min: 0, max: 10 },
  submerged_mining_speed: { min: 0, max: 20 },
  sweeping_damage_ratio: { min: 0, max: 1 },
  tempt_range: { min: 0, max: 2048 },
  water_movement_efficiency: { min: 0, max: 1 },
  waypoint_receive_range: { min: 0, max: 60000000 },
  waypoint_transmit_range: { min: 0, max: 60000000 }
} as const satisfies Record<string, JavaAttributeRange>;

const LIVING: Readonly<Record<string, number>> = {
  air_drag_modifier: 1,
  armor: 0,
  armor_toughness: 0,
  attack_knockback: 0,
  below_name_distance: 10,
  bounciness: 0,
  burning_time: 1,
  camera_distance: 4,
  entity_interaction_range: 3,
  explosion_knockback_resistance: 0,
  fall_damage_multiplier: 1,
  friction_modifier: 1,
  gravity: 0.08,
  jump_strength: 0.41999998688697815,
  knockback_resistance: 0,
  max_absorption: 0,
  max_health: 20,
  movement_efficiency: 0,
  movement_speed: 0.7,
  name_tag_distance: 64,
  oxygen_bonus: 0,
  safe_fall_distance: 3,
  scale: 1,
  step_height: 0.6,
  water_movement_efficiency: 0,
  waypoint_transmit_range: 0
};

const BY_TYPE: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  allay: { attack_damage: 2, flying_speed: 0.10000000149011612, follow_range: 16, movement_speed: 0.10000000149011612 },
  armadillo: { follow_range: 16, max_health: 12, movement_speed: 0.14, tempt_range: 10 },
  armor_stand: { step_height: 0 },
  axolotl: { attack_damage: 2, follow_range: 16, max_health: 14, movement_speed: 1, step_height: 1, tempt_range: 10 },
  bat: { follow_range: 16, max_health: 6 },
  bee: { attack_damage: 2, flying_speed: 0.6000000238418579, follow_range: 16, max_health: 10, movement_speed: 0.30000001192092896, tempt_range: 10 },
  blaze: { attack_damage: 6, follow_range: 48, movement_speed: 0.23000000417232513 },
  bogged: { attack_damage: 2, follow_range: 16, max_health: 16, movement_speed: 0.25 },
  breeze: { attack_damage: 3, follow_range: 24, max_health: 30, movement_speed: 0.6299999952316284 },
  camel: { fall_damage_multiplier: 0.5, follow_range: 16, max_health: 32, movement_speed: 0.09000000357627869, safe_fall_distance: 6, step_height: 1.5, tempt_range: 10 },
  camel_husk: { fall_damage_multiplier: 0.5, follow_range: 16, max_health: 32, movement_speed: 0.09000000357627869, safe_fall_distance: 6, step_height: 1.5, tempt_range: 10 },
  cat: { attack_damage: 3, follow_range: 16, max_health: 10, movement_speed: 0.30000001192092896, tempt_range: 10 },
  cave_spider: { attack_damage: 2, follow_range: 16, max_health: 12, movement_speed: 0.30000001192092896 },
  chicken: { follow_range: 16, max_health: 4, movement_speed: 0.25, tempt_range: 10 },
  cod: { follow_range: 16, max_health: 3 },
  copper_golem: { follow_range: 16, max_health: 12, movement_speed: 0.20000000298023224, step_height: 1 },
  cow: { follow_range: 16, max_health: 10, movement_speed: 0.20000000298023224, tempt_range: 10 },
  creaking: { attack_damage: 3, follow_range: 32, max_health: 1, movement_speed: 0.4000000059604645, step_height: 1.0625 },
  creeper: { attack_damage: 2, follow_range: 16, movement_speed: 0.25 },
  dolphin: { attack_damage: 3, follow_range: 16, max_health: 10, movement_speed: 1.2000000476837158 },
  donkey: { fall_damage_multiplier: 0.5, follow_range: 16, jump_strength: 0.5, max_health: 53, movement_speed: 0.17499999701976776, safe_fall_distance: 6, step_height: 1, tempt_range: 10 },
  drowned: { armor: 2, attack_damage: 3, follow_range: 35, movement_speed: 0.23000000417232513, spawn_reinforcements: 0, step_height: 1 },
  elder_guardian: { attack_damage: 8, follow_range: 16, max_health: 80, movement_speed: 0.30000001192092896 },
  ender_dragon: { camera_distance: 16, follow_range: 16, max_health: 200 },
  enderman: { attack_damage: 7, follow_range: 64, max_health: 40, movement_speed: 0.30000001192092896, step_height: 1 },
  endermite: { attack_damage: 2, follow_range: 16, max_health: 8, movement_speed: 0.25 },
  evoker: { attack_damage: 2, follow_range: 12, max_health: 24, movement_speed: 0.5 },
  fox: { attack_damage: 2, follow_range: 32, max_health: 10, movement_speed: 0.30000001192092896, safe_fall_distance: 5, tempt_range: 10 },
  frog: { attack_damage: 10, follow_range: 16, max_health: 10, movement_speed: 1, step_height: 1, tempt_range: 10 },
  ghast: { camera_distance: 8, flying_speed: 0.06, follow_range: 100, max_health: 10 },
  giant: { attack_damage: 50, camera_distance: 16, follow_range: 16, max_health: 100, movement_speed: 0.5 },
  glow_squid: { follow_range: 16, max_health: 10 },
  goat: { attack_damage: 2, follow_range: 16, max_health: 10, movement_speed: 0.20000000298023224, tempt_range: 10 },
  guardian: { attack_damage: 6, follow_range: 16, max_health: 30, movement_speed: 0.5 },
  happy_ghast: { camera_distance: 8, flying_speed: 0.05, follow_range: 16, movement_speed: 0.05, tempt_range: 16 },
  hoglin: { attack_damage: 6, attack_knockback: 1, follow_range: 16, knockback_resistance: 0.6000000238418579, max_health: 40, movement_speed: 0.30000001192092896 },
  horse: { fall_damage_multiplier: 0.5, follow_range: 16, jump_strength: 0.7, max_health: 53, movement_speed: 0.22499999403953552, safe_fall_distance: 6, step_height: 1, tempt_range: 10 },
  husk: { armor: 2, attack_damage: 3, follow_range: 35, movement_speed: 0.23000000417232513, spawn_reinforcements: 0 },
  illusioner: { attack_damage: 2, follow_range: 18, max_health: 32, movement_speed: 0.5 },
  iron_golem: { attack_damage: 15, follow_range: 16, knockback_resistance: 1, max_health: 100, movement_speed: 0.25, step_height: 1 },
  llama: { fall_damage_multiplier: 0.5, follow_range: 16, jump_strength: 0.5, max_health: 53, movement_speed: 0.17499999701976776, safe_fall_distance: 6, step_height: 1, tempt_range: 10 },
  magma_cube: { attack_damage: 2, follow_range: 16, movement_speed: 0.20000000298023224 },
  mannequin: {},
  mooshroom: { follow_range: 16, max_health: 10, movement_speed: 0.20000000298023224, tempt_range: 10 },
  mule: { fall_damage_multiplier: 0.5, follow_range: 16, jump_strength: 0.5, max_health: 53, movement_speed: 0.17499999701976776, safe_fall_distance: 6, step_height: 1, tempt_range: 10 },
  nautilus: { attack_damage: 3, follow_range: 16, knockback_resistance: 0.30000001192092896, max_health: 15, movement_speed: 1, tempt_range: 10 },
  ocelot: { attack_damage: 3, follow_range: 16, max_health: 10, movement_speed: 0.30000001192092896, tempt_range: 10 },
  panda: { attack_damage: 6, follow_range: 16, movement_speed: 0.15000000596046448, tempt_range: 10 },
  parched: { attack_damage: 2, follow_range: 16, max_health: 16, movement_speed: 0.25 },
  parrot: { attack_damage: 3, flying_speed: 0.4000000059604645, follow_range: 16, max_health: 6, movement_speed: 0.20000000298023224, tempt_range: 10 },
  phantom: { attack_damage: 2, follow_range: 16 },
  pig: { follow_range: 16, max_health: 10, movement_speed: 0.25, tempt_range: 10 },
  piglin: { attack_damage: 5, follow_range: 16, max_health: 16, movement_speed: 0.3499999940395355 },
  piglin_brute: { attack_damage: 7, follow_range: 12, max_health: 50, movement_speed: 0.3499999940395355 },
  pillager: { attack_damage: 5, follow_range: 32, max_health: 24, movement_speed: 0.3499999940395355 },
  player: { attack_damage: 1, attack_speed: 4, block_break_speed: 1, block_interaction_range: 4.5, luck: 0, mining_efficiency: 0, movement_speed: 0.10000000149011612, sneaking_speed: 0.3, submerged_mining_speed: 0.2, sweeping_damage_ratio: 0, waypoint_receive_range: 60000000, waypoint_transmit_range: 60000000 },
  polar_bear: { attack_damage: 6, follow_range: 20, max_health: 30, movement_speed: 0.25, tempt_range: 10 },
  pufferfish: { follow_range: 16, max_health: 3 },
  rabbit: { attack_damage: 3, follow_range: 16, max_health: 3, movement_speed: 0.30000001192092896, tempt_range: 10 },
  ravager: { attack_damage: 12, attack_knockback: 1.5, follow_range: 32, knockback_resistance: 0.75, max_health: 100, movement_speed: 0.3, step_height: 1 },
  salmon: { follow_range: 16, max_health: 3 },
  sheep: { follow_range: 16, max_health: 8, movement_speed: 0.23000000417232513, tempt_range: 10 },
  shulker: { follow_range: 16, max_health: 30 },
  silverfish: { attack_damage: 1, follow_range: 16, max_health: 8, movement_speed: 0.25 },
  skeleton: { attack_damage: 2, follow_range: 16, movement_speed: 0.25 },
  skeleton_horse: { fall_damage_multiplier: 0.5, follow_range: 16, jump_strength: 0.7, max_health: 15, movement_speed: 0.20000000298023224, safe_fall_distance: 6, step_height: 1, tempt_range: 10 },
  slime: { attack_damage: 2, follow_range: 16 },
  sniffer: { follow_range: 16, max_health: 14, movement_speed: 0.10000000149011612, tempt_range: 10 },
  snow_golem: { follow_range: 16, max_health: 4, movement_speed: 0.20000000298023224 },
  spider: { attack_damage: 2, follow_range: 16, max_health: 16, movement_speed: 0.30000001192092896 },
  squid: { follow_range: 16, max_health: 10 },
  stray: { attack_damage: 2, follow_range: 16, movement_speed: 0.25 },
  strider: { follow_range: 16, movement_speed: 0.17499999701976776, tempt_range: 10 },
  sulfur_cube: { follow_range: 16, tempt_range: 8 },
  tadpole: { follow_range: 16, max_health: 6, movement_speed: 1, tempt_range: 10 },
  trader_llama: { fall_damage_multiplier: 0.5, follow_range: 16, jump_strength: 0.5, max_health: 53, movement_speed: 0.17499999701976776, safe_fall_distance: 6, step_height: 1, tempt_range: 10 },
  tropical_fish: { follow_range: 16, max_health: 3 },
  turtle: { follow_range: 16, max_health: 30, movement_speed: 0.25, step_height: 1, tempt_range: 10 },
  vex: { attack_damage: 4, follow_range: 16, max_health: 14 },
  villager: { follow_range: 16, movement_speed: 0.5 },
  vindicator: { attack_damage: 5, follow_range: 12, max_health: 24, movement_speed: 0.3499999940395355 },
  wandering_trader: { follow_range: 16 },
  warden: { attack_damage: 30, attack_knockback: 1.5, follow_range: 24, knockback_resistance: 1, max_health: 500, movement_speed: 0.30000001192092896 },
  witch: { attack_damage: 2, follow_range: 16, max_health: 26, movement_speed: 0.25 },
  wither: { armor: 4, attack_damage: 2, flying_speed: 0.6000000238418579, follow_range: 40, max_health: 300, movement_speed: 0.6000000238418579 },
  wither_skeleton: { attack_damage: 2, follow_range: 16, movement_speed: 0.25 },
  wolf: { attack_damage: 4, follow_range: 16, max_health: 8, movement_speed: 0.30000001192092896, tempt_range: 10 },
  zoglin: { attack_damage: 6, attack_knockback: 1, follow_range: 16, knockback_resistance: 0.6000000238418579, max_health: 40, movement_speed: 0.30000001192092896 },
  zombie: { armor: 2, attack_damage: 3, follow_range: 35, movement_speed: 0.23000000417232513, spawn_reinforcements: 0 },
  zombie_horse: { fall_damage_multiplier: 0.5, follow_range: 16, jump_strength: 0.7, max_health: 25, movement_speed: 0.22499999403953552, safe_fall_distance: 6, step_height: 1, tempt_range: 10 },
  zombie_nautilus: { attack_damage: 3, follow_range: 16, knockback_resistance: 0.30000001192092896, max_health: 15, movement_speed: 1.100000023841858, tempt_range: 10 },
  zombie_villager: { armor: 2, attack_damage: 3, follow_range: 35, movement_speed: 0.23000000417232513, spawn_reinforcements: 0 },
  zombified_piglin: { armor: 2, attack_damage: 5, follow_range: 35, movement_speed: 0.23000000417232513, spawn_reinforcements: 0 }
};

/** 既定値と違う基礎値で現れる種別と属性。載っていないものは既定値で現れる。 */
export const JAVA_SPAWN_BASES: Readonly<Record<string, Readonly<Record<string, JavaSpawnBase>>>> = {
  donkey: { max_health: { nbt: 53, natural: "random" } },
  drowned: { spawn_reinforcements: { nbt: 0, natural: "random" } },
  goat: { attack_damage: { nbt: 2, natural: "age" } },
  hoglin: { attack_damage: { nbt: 6, natural: "age" } },
  horse: { jump_strength: { nbt: 0.7, natural: "random" }, max_health: { nbt: 53, natural: "random" }, movement_speed: { nbt: 0.22499999403953552, natural: "random" } },
  husk: { spawn_reinforcements: { nbt: 0, natural: "random" } },
  llama: { max_health: { nbt: 53, natural: "random" } },
  magma_cube: { armor: { nbt: 3, natural: "size" }, attack_damage: { nbt: 1, natural: "size" }, max_health: { nbt: 1, natural: "size" }, movement_speed: { nbt: 0.30000001192092896, natural: "size" } },
  mule: { max_health: { nbt: 53, natural: "random" } },
  panda: { max_health: { nbt: 20, natural: "random" }, movement_speed: { nbt: 0.15000000596046448, natural: "random" } },
  skeleton_horse: { jump_strength: { nbt: 0.7, natural: "random" } },
  slime: { attack_damage: { nbt: 1, natural: "size" }, max_health: { nbt: 1, natural: "size" }, movement_speed: { nbt: 0.30000001192092896, natural: "size" } },
  sulfur_cube: { max_health: { nbt: 4, natural: "size" }, movement_speed: { nbt: 0.30000001192092896, natural: "size" } },
  trader_llama: { max_health: { nbt: 53, natural: "random" } },
  wither_skeleton: { attack_damage: { nbt: 2, natural: 4 } },
  zoglin: { attack_damage: { nbt: 6, natural: "age" } },
  zombie: { spawn_reinforcements: { nbt: 0, natural: "random" } },
  zombie_horse: { jump_strength: { nbt: 0.7, natural: "random" }, movement_speed: { nbt: 0.22499999403953552, natural: "random" } },
  zombie_villager: { spawn_reinforcements: { nbt: 0, natural: "random" } }
};
