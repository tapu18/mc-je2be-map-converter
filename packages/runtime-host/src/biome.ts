// Shared IDs from the Java 26.3 built-in biome registry and Bedrock's MinecraftBiomeTypes.
// Bedrock's the_end also represents multiple Java outer-island biomes.
const sharedIds = new Set([
  "bamboo_jungle", "basalt_deltas", "beach", "birch_forest", "cherry_grove",
  "cold_ocean", "crimson_forest", "dappled_forest", "deep_cold_ocean", "deep_dark",
  "deep_frozen_ocean", "deep_lukewarm_ocean", "deep_ocean", "desert", "dripstone_caves",
  "flower_forest", "forest", "frozen_ocean", "frozen_peaks", "frozen_river", "grove",
  "jagged_peaks", "jungle", "lukewarm_ocean", "lush_caves", "mangrove_swamp", "meadow",
  "ocean", "pale_garden", "plains", "river", "savanna", "savanna_plateau", "snowy_slopes",
  "stony_peaks", "sulfur_caves", "sunflower_plains", "taiga", "warm_ocean", "warped_forest",
]);

const renamedIds = new Map([
  ["birch_forest_mutated", "old_growth_birch_forest"],
  ["cold_beach", "snowy_beach"],
  ["cold_taiga", "snowy_taiga"],
  ["extreme_hills", "windswept_hills"],
  ["extreme_hills_mutated", "windswept_gravelly_hills"],
  ["extreme_hills_plus_trees", "windswept_forest"],
  ["hell", "nether_wastes"],
  ["ice_plains", "snowy_plains"],
  ["ice_plains_spikes", "ice_spikes"],
  ["jungle_edge", "sparse_jungle"],
  ["mega_taiga", "old_growth_pine_taiga"],
  ["mesa", "badlands"],
  ["mesa_bryce", "eroded_badlands"],
  ["mesa_plateau_stone", "wooded_badlands"],
  ["mushroom_island", "mushroom_fields"],
  ["redwood_taiga_mutated", "old_growth_spruce_taiga"],
  ["roofed_forest", "dark_forest"],
  ["savanna_mutated", "windswept_savanna"],
  ["soulsand_valley", "soul_sand_valley"],
  ["stone_beach", "stony_shore"],
  ["swampland", "swamp"],
]);

export function javaBiomeId(id: string): string | undefined {
  if (!id.startsWith("minecraft:")) return;
  const name = id.slice("minecraft:".length);
  if (sharedIds.has(name)) return id;
  const renamed = renamedIds.get(name);
  return renamed && `minecraft:${renamed}`;
}
