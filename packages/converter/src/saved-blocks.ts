// Block entity data that Chunker 1.21.0 does not carry over as it is (#952): the open page of lecterns and the loot tables of containers.
// Measured with BDS in poc/terrain-converter/saved-blocks.servers.test.ts.
import { blockEntities, child, nbt, type NbtCompound } from "@je2be/core";
import { editBlockEntities, type BlockEntityEdit } from "./bedrock-db.ts";

export interface SavedBlockIssue {
  /** lectern_page: the comparator output may differ. loot_table: the container arrives without its loot. */
  kind: "lectern_page" | "loot_table";
  dimension: string;
  pos: [number, number, number];
  block: string;
  detail: string;
}

/** A decorated pot whose table Bedrock also has. */
export interface PotLootTable { dimension: string; pos: [number, number, number]; table: string }
export interface SavedBlocks { issues: SavedBlockIssue[]; pots: PotLootTable[] }

/** Java 26.3 container tables that BDS 1.26.70.3 has too, after Chunker renames some of them. The server test compares both. */
const VANILLA_TABLES: Record<string, readonly string[]> = {
  "chests": [
    "abandoned_camp_common_chest", "abandoned_camp_secret_chest", "abandoned_mineshaft", "ancient_city", "ancient_city_ice_box",
    "bastion_bridge", "bastion_hoglin_stable", "bastion_other", "bastion_treasure", "buried_treasure", "desert_pyramid",
    "end_city_treasure", "igloo_chest", "jungle_temple", "jungle_temple_dispenser", "nether_bridge", "pillager_outpost",
    "ruined_portal", "shipwreck_map", "shipwreck_supply", "shipwreck_treasure", "simple_dungeon", "spawn_bonus_chest",
    "stronghold_corridor", "stronghold_crossing", "stronghold_library", "underwater_ruin_big", "underwater_ruin_small",
    "woodland_mansion",
  ],
  "chests/trial_chambers": [
    "corridor", "entrance", "intersection", "intersection_barrel", "reward", "reward_common", "reward_ominous",
    "reward_ominous_common", "reward_ominous_rare", "reward_ominous_unique", "reward_rare", "reward_unique", "supply",
  ],
  "chests/village": [
    "village_armorer", "village_butcher", "village_cartographer", "village_desert_house", "village_fletcher", "village_mason",
    "village_plains_house", "village_savanna_house", "village_shepherd", "village_snowy_house", "village_taiga_house",
    "village_tannery", "village_temple", "village_toolsmith", "village_weaponsmith",
  ],
  "dispensers/trial_chambers": ["chamber", "corridor", "water"],
  "pots/trial_chambers": ["corridor"],
};
export const bedrockContainerTables: ReadonlySet<string> = new Set(Object.entries(VANILLA_TABLES).flatMap(([directory, names]) => names.map(name => `minecraft:${directory}/${name}`)));

/** Block entities whose items come from `LootTable`. */
const lootable = /^minecraft:(?:chest|trapped_chest|copper_chest|barrel|hopper|dispenser|dropper|shulker_box|crafter|decorated_pot)$/;

export function savedBlocksInChunk(chunk: NbtCompound, dimension: string, found: SavedBlocks): void {
  for (const be of blockEntities(chunk)) {
    const block = child(be, "id")?.value;
    if (typeof block !== "string") continue;
    const pos = ["x", "y", "z"].map(axis => Number(child(be, axis)?.value)) as [number, number, number];
    const page = child(be, "Page")?.value;
    if (block === "minecraft:lectern" && child(be, "Book") && typeof page === "number" && page > 0) {
      found.issues.push({kind: "lectern_page", dimension, pos, block, detail: `${page + 1} ページ目`});
    }
    const table = child(be, "LootTable")?.value;
    if (!lootable.test(block) || typeof table !== "string" || !table) continue;
    const id = table.includes(":") ? table : `minecraft:${table}`;
    if (!bedrockContainerTables.has(id)) found.issues.push({kind: "loot_table", dimension, pos, block, detail: `${id}（BE にないルートテーブル）`});
    else if (block === "minecraft:decorated_pot") found.pots.push({dimension, pos, table: id});
  }
}

/** Java 26.3 saves `sherds` by side. Before, it was a list in this order. */
const SIDES = ["back", "left", "right", "front"];
const SIDES_VERSION = 5023;

/**
 * Java upgrades a chunk only when it loads it, so a 26.3 world can hold pots in the old form. Chunker goes by the version of the
 * world and drops those pots with all their data. Gives the pot the new form, and returns whether it changed.
 */
export function upgradePotSherds(be: NbtCompound, worldDataVersion: number | undefined): boolean {
  const sherds = child(be, "sherds");
  if (worldDataVersion === undefined || worldDataVersion < SIDES_VERSION || child(be, "id")?.value !== "minecraft:decorated_pot" || sherds?.type !== "list") return false;
  be.value.set("sherds", nbt.compound(new Map(sherds.value.slice(0, SIDES.length).map((id, i) => [SIDES[i]!, nbt.compound({id})]))));
  return true;
}

/** Chunker keeps the table of every container except pots. Write theirs into its output, and report those that are not there. */
export function restorePotLootTables(db: string, {pots, issues}: SavedBlocks): void {
  const missing = editBlockEntities(db, pots.map(pot => ({
    ...pot, id: "DecoratedPot",
    apply: (be: NbtCompound) => {
      be.value.set("LootTable", nbt.string(`loot_tables/${pot.table.slice("minecraft:".length)}.json`));
      be.value.set("LootTableSeed", nbt.int(0));
    },
  } satisfies BlockEntityEdit & PotLootTable)));
  for (const {dimension, pos, table} of missing) {
    issues.push({kind: "loot_table", dimension, pos, block: "minecraft:decorated_pot", detail: `${table}（変換後のワールドに飾り壺がない）`});
  }
}
