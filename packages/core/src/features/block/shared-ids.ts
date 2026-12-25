// Bedrock block types that once shared an ID with others (#1477, #1500, #1547). Measured by poc/get-blocks-filter.

/**
 * `Block.matches`, `getBlocks` and the commands `execute if block` and `clone … filtered` take each of these types for the listed ones too. The
 * reverse does not hold. Bedrock-only types that no Java block becomes (`deprecated_anvil`, `underwater_tnt`) are left out.
 */
const sharedIds: ReadonlyMap<string, readonly string[]> = new Map(Object.entries({
  anvil: ["chipped_anvil", "damaged_anvil"],
  cobblestone_wall: [
    "andesite_wall", "brick_wall", "diorite_wall", "end_stone_brick_wall", "granite_wall", "mossy_cobblestone_wall", "mossy_stone_brick_wall",
    "nether_brick_wall", "prismarine_wall", "red_nether_brick_wall", "red_sandstone_wall", "sandstone_wall", "stone_brick_wall",
  ],
  dirt: ["coarse_dirt"],
  prismarine: ["dark_prismarine", "prismarine_bricks"],
  purpur_block: ["purpur_pillar"],
  quartz_block: ["chiseled_quartz_block", "quartz_pillar", "smooth_quartz"],
  red_sandstone: ["chiseled_red_sandstone", "cut_red_sandstone", "smooth_red_sandstone"],
  sand: ["red_sand"],
  sandstone: ["chiseled_sandstone", "cut_sandstone", "smooth_sandstone"],
  sponge: ["wet_sponge"],
  stone: ["granite", "polished_granite", "diorite", "polished_diorite", "andesite", "polished_andesite"],
  tnt: [],
}).map(([id, others]) => [`minecraft:${id}`, others.map(other => `minecraft:${other}`)]));

/** Whether Bedrock's queries for this type also match other types, so the type ID must be compared as well. */
export const sharesId = (id: string): boolean => sharedIds.has(id);

/** The other types, among those that Java blocks become, that a Bedrock condition on this type also matches. */
export const alsoMatched = (id: string): readonly string[] => sharedIds.get(id) ?? [];
