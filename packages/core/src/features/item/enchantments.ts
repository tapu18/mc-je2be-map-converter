// Bedrock enchantment limits measured with ItemEnchantableComponent on BDS 1.26.70.3 (#1012).
// item-command.servers.test.ts checks representative sword and enchanted book results.

const maxLevels: Record<string, number> = {
  aqua_affinity: 1, bane_of_arthropods: 5, binding: 1, blast_protection: 4, breach: 4, channeling: 1, density: 5, depth_strider: 3,
  efficiency: 5, feather_falling: 4, fire_aspect: 2, fire_protection: 4, flame: 1, fortune: 3, frost_walker: 2, impaling: 5, infinity: 1,
  knockback: 2, looting: 3, loyalty: 3, luck_of_the_sea: 3, lunge: 3, lure: 3, mending: 1, multishot: 1, piercing: 4, power: 5,
  projectile_protection: 4, protection: 4, punch: 2, quick_charge: 3, respiration: 3, riptide: 3, sharpness: 5, silk_touch: 1, smite: 5,
  soul_speed: 3, swift_sneak: 3, thorns: 3, unbreaking: 3, vanishing: 1, wind_burst: 3,
};
const bedrockIds: Record<string, string> = {binding_curse: "binding", vanishing_curse: "vanishing"};
const javaIds = new Map(Object.entries(bedrockIds).map(([java, bedrock]) => [bedrock, java]));
/** The Java ID, with a namespace, of a Bedrock enchantment ID without one. */
export const javaEnchantmentId = (id: string): string => "minecraft:" + (javaIds.get(id) ?? id);

const worn = "mending unbreaking vanishing", armor = `binding blast_protection fire_protection projectile_protection protection thorns ${worn}`;
const melee = `bane_of_arthropods fire_aspect knockback looting sharpness smite ${worn}`, digging = `efficiency fortune silk_touch ${worn}`;
const itemKinds: [RegExp, string][] = [
  [/^(enchanted_)?book$/, Object.keys(maxLevels).join(" ")],
  [/_(pickaxe|shovel|hoe)$/, digging],
  [/_axe$/, `bane_of_arthropods sharpness smite ${digging}`],
  [/_sword$/, melee], [/_spear$/, `lunge ${melee}`],
  [/_helmet$/, `aqua_affinity respiration ${armor}`], [/_chestplate$/, armor], [/_leggings$/, `swift_sneak ${armor}`],
  [/_boots$/, `depth_strider feather_falling frost_walker soul_speed ${armor}`],
  [/^(brush|shield|flint_and_steel|(carrot|warped_fungus)_on_a_stick)$/, worn],
  [/^bow$/, `flame infinity power punch ${worn}`], [/^crossbow$/, `multishot piercing quick_charge ${worn}`],
  [/^trident$/, `channeling impaling loyalty riptide ${worn}`], [/^mace$/, `bane_of_arthropods breach density fire_aspect smite wind_burst ${worn}`],
  [/^fishing_rod$/, `luck_of_the_sea lure ${worn}`], [/^shears$/, `efficiency silk_touch ${worn}`], [/^elytra$/, `binding ${worn}`],
  [/^(recovery_)?compass$/, "vanishing"],
  [/^(carved_pumpkin|(player|dragon|zombie|piglin|creeper)_head|(wither_)?skeleton_skull)$/, "binding vanishing"],
];
/** At most one of each group. */
const exclusive = [
  "protection blast_protection fire_protection projectile_protection", "sharpness smite bane_of_arthropods density breach", "silk_touch fortune",
  "infinity mending", "multishot piercing", "riptide loyalty", "riptide channeling", "depth_strider frost_walker",
].map(group => group.split(" "));

/** Bedrock enchantment IDs, without a namespace, that the item can have. */
export function bedrockEnchantmentsOf(id: string): ReadonlySet<string> {
  const name = id.replace(/^minecraft:/, "");
  return new Set(itemKinds.find(([pattern]) => pattern.test(name))?.[1].split(" "));
}

/**
 * The closest enchantments that Bedrock accepts on the item, in Bedrock IDs, and what is lost. Of conflicting ones, Protection
 * and Sharpness win, as they cover the cases of the others; otherwise the first one stays.
 */
export function bedrockEnchantments(item: string, levels: readonly (readonly [string, number])[]): {levels: [string, number][]; lost: string[]} {
  const accepted = bedrockEnchantmentsOf(item), kept = new Map<string, number>(), lost: string[] = [];
  const general = (id: string) => Number(!/^(minecraft:)?(protection|sharpness)$/.test(id));
  for (const [java, level] of [...levels].sort(([a], [b]) => general(a) - general(b))) {
    const name = java.replace(/^minecraft:/, ""), id = bedrockIds[name] ?? name;
    const rival = exclusive.filter(group => group.includes(id)).flat().find(other => other !== id && kept.has(other));
    if (!accepted.has(id)) lost.push(`${name} は ${Object.hasOwn(maxLevels, id) ? "このアイテムに付かない" : "BE にない"}`);
    else if (rival) lost.push(`${name} は ${rival} と同時に付かない`);
    else {
      kept.set(id, Math.min(level, maxLevels[id]!));
      if (level > maxLevels[id]!) lost.push(`${name} のレベル ${level} は ${maxLevels[id]} に下げる`);
    }
  }
  return {levels: [...kept].map(([id, level]) => ["minecraft:" + id, level]), lost};
}
