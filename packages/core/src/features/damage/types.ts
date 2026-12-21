/**
 * Java's damage types (26.3) and the Bedrock cause that hurts alike (#962). The properties come from the vanilla
 * damage type definitions and tags; poc/damage measured both sides, and docs/findings/05-コマンドの意味の違い/962-damage.md has
 * the results.
 */
export interface DamageType {
  /** Value of Bedrock's `EntityDamageCause` with the same treatment of armor, resistance and fire resistance. */
  cause: string;
  /** Set when Bedrock has no such cause: `cause` hurts alike but names another reason of death. */
  substitute?: true;
  /** Difficulty scales the damage to players even without an attacker. */
  alwaysScales?: true;
  /** An attacker or a position does not push the target. */
  noKnockback?: true;
  bypassesInvulnerability?: true;
  /** What happens to an armor stand. Others leave it alone. */
  armorStand?: "remove" | "explode" | "kill" | "hit";
}

/** Bypasses armor, but neither effects nor the cooldown after a hit, and no vanilla mob treats it specially. */
const plain = "flyIntoWall";
const substitute = {cause: plain, substitute: true} as const;
const noKnockback = true, explosion = {cause: "entityExplosion", alwaysScales: true, noKnockback, armorStand: "explode"} as const;
const beyond = {cause: "void", noKnockback, bypassesInvulnerability: true, armorStand: "remove"} as const;
const projectile = {cause: "entityAttack"} as const, deadly = {...projectile, armorStand: "kill"} as const;

const TYPES: Readonly<Record<string, DamageType>> = {
  arrow: deadly,
  bad_respawn_point: {...explosion, cause: "blockExplosion"},
  cactus: {cause: "contact", noKnockback},
  campfire: {cause: "fire", noKnockback},
  cramming: {...substitute, noKnockback},
  dragon_breath: {...substitute, noKnockback},
  drown: {cause: "drowning", noKnockback},
  dry_out: {cause: "temperature", noKnockback},
  ender_pearl: {cause: "fall", noKnockback},
  explosion, player_explosion: explosion,
  fall: {cause: "fall", noKnockback},
  falling_anvil: {cause: "anvil"},
  falling_block: {cause: "fallingBlock"},
  falling_stalactite: {cause: "stalactite"},
  // Fire resistance stops fireballs, which only the fire causes give.
  fireball: {cause: "fire", armorStand: "kill"},
  fireworks: {cause: "fireworks", armorStand: "explode"},
  fly_into_wall: {cause: "flyIntoWall", noKnockback},
  freeze: {cause: "freezing", noKnockback},
  generic: {...substitute, noKnockback},
  // Bedrock's selfDestruct also ignores the cooldown and absorption, which Java's does not.
  generic_kill: beyond,
  hot_floor: {cause: "magma", noKnockback},
  in_fire: {cause: "fire", noKnockback},
  // BDS refuses `suffocation` from scripts.
  in_wall: {...substitute, noKnockback},
  indirect_magic: {cause: "magic"},
  lava: {cause: "lava", noKnockback},
  lightning_bolt: {cause: "lightning", noKnockback},
  mace_smash: {cause: "maceSmash", armorStand: "hit"},
  magic: {cause: "magic", noKnockback},
  mob_attack: {cause: "entityAttack"},
  mob_attack_no_aggro: {cause: "entityAttack"},
  mob_projectile: projectile,
  on_fire: {cause: "fireTick", noKnockback},
  out_of_world: beyond,
  outside_border: {...substitute, noKnockback},
  player_attack: {cause: "entityAttack", armorStand: "hit"},
  sonic_boom: {cause: "sonicBoom", alwaysScales: true},
  spear: {cause: "entityAttack", noKnockback, armorStand: "hit"},
  spit: projectile,
  stalagmite: {cause: "stalagmite", noKnockback},
  starve: {cause: "starve", noKnockback},
  sting: {cause: "entityAttack"},
  sulfur_cube_hot: {cause: "magma", noKnockback},
  sweet_berry_bush: {cause: "contact", noKnockback},
  thorns: {cause: "thorns"},
  thrown: projectile,
  trident: deadly,
  unattributed_fireball: {cause: "fire"},
  wind_charge: deadly,
  wither: {cause: "wither", noKnockback},
  wither_skull: deadly,
};

/** Java types whose damage a projectile deals. */
const projectiles = new Set(["arrow", "trident", "mob_projectile", "thrown", "spit", "wind_charge", "wither_skull"]);
const name = (id: string) => id.replace(/^minecraft:/, "");

/** Undefined for types of data packs. */
export const damageType = (id: string): DamageType | undefined => Object.hasOwn(TYPES, name(id)) ? TYPES[name(id)] : undefined;
export const isProjectileDamage = (id: string): boolean => projectiles.has(name(id));
export const damageTypeIds: readonly string[] = Object.keys(TYPES).map(id => `minecraft:${id}`);

export type Difficulty = "peaceful" | "easy" | "normal" | "hard";
/** What a difficulty makes of damage to players. Both editions use the same formula. */
export function scaleDamage(amount: number, difficulty: Difficulty): number {
  switch (difficulty) {
    case "peaceful": return 0;
    case "easy": return Math.min(amount / 2 + 1, amount);
    case "normal": return amount;
    case "hard": return amount * 1.5;
  }
}
