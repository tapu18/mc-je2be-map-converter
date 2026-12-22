// Containers saved with a loot table (#952, #1132). Bedrock rolls its own tables. Those of the data packs are rolled by the
// runtime, except for decorated pots: no script can write into them, so they get a Bedrock table in the pack.
import { containerLockKey, deserializeStorage, earlyLootProblems, missingLootTable, nbt, stackSpec, type ItemComponent, type LootFunction, type LootTable, type MappingLookup, type NbtCompound, type Predicate } from "@je2be/core";
import { editBlockEntities } from "./bedrock-db.ts";
import { bedrockContainerTables, type SavedBlockIssue, type SavedLootContainer } from "./saved-blocks.ts";

export interface LootSources {
  tables: ReadonlyMap<string, LootTable>;
  predicates: ReadonlyMap<string, Predicate>;
  /** What the converter left out of each table. */
  problems: ReadonlyMap<string, readonly string[]>;
  mappings?: MappingLookup | undefined;
}
type Site = Pick<SavedLootContainer, "dimension" | "pos" | "block">;
export interface SavedLoot {
  issues: SavedBlockIssue[];
  /** Containers that the runtime fills, by `containerLockKey`. */
  runtime: [string, string][];
  /** The sites of `runtime`, where the name of the table must go: no such table exists in Bedrock. */
  named: Site[];
  /** Bedrock table of each pot, as a path from the root of a pack. */
  pots: (Site & {table: string})[];
  /** Bedrock tables for the pack, by path. */
  files: [string, object][];
}

/** Every Java item that does not stack to 64, and some that do. A larger count would split, and a pot takes one stack only. */
const smallStack = /(?:_boat|_raft|bucket|_soup|_stew|bed|bundle|_harness|shulker_box|_pattern|bow|brush|cake|_on_a_stick|_boots|_chestplate|_helmet|_leggings|minecart|_axe|_hoe|_pickaxe|_shovel|_spear|_sword|_horse_armor|_nautilus_armor|elytra|_book|fishing_rod|flint_and_steel|goat_horn|potion|mace|saddle|shears|shield|spyglass|totem_of_undying|trident|wolf_armor|debug_stick|sign|banner|cushion|(?<!spawn_)egg|armor_stand|ender_pearl|honey_bottle|snowball)$|:music_disc_/;

type BedrockEntry = {type: "empty"; weight: number} | {type: "item"; name: string; weight: number; functions?: object[]};
class Unsupported extends Error {}
const MAX_WEIGHT = 1_000_000;

/** The Bedrock table that gives what Java puts in a pot, with the components that get lost, or why there is none. */
export function bedrockPotTable(id: string, {tables, mappings}: LootSources): {table: object; lost: string[]} | string {
  const lost = new Set<string>();
  const item = (java: string, weight: number, functions: readonly LootFunction[]): BedrockEntry => {
    const name = java === "minecraft:written_book" ? undefined : mappings?.scriptItem(java);
    if (!name) throw new Unsupported(`飾り壺の表に書けないアイテム ${java}`);
    let count: number | {min: number; max: number} = 1;
    const components: NbtCompound = nbt.compound({});
    for (const fn of functions) {
      if (fn.when) throw new Unsupported("飾り壺では条件付きの修飾子を再現できない");
      if (fn.kind === "count" && !fn.add && (typeof fn.count === "number" || "min" in fn.count)) count = fn.count;
      else if (fn.kind === "count") throw new Unsupported("飾り壺ではこの個数の決め方を再現できない");
      else if (fn.kind === "set" && !fn.remove) for (const [key, value] of deserializeStorage(fn.components).value) components.value.set(key, value);
      else lost.add(`${java} の修飾子 ${fn.kind}`);
    }
    const [min, max] = typeof count === "number" ? [count, count] : [count.min, count.max];
    if (min < 1 || max < min || max > 64 || max > 1 && smallStack.test(java)) throw new Unsupported(`飾り壺では ${java} の個数 ${min}〜${max} を再現できない`);
    const texts: ItemComponent[] = [];
    for (const [key, value] of components.value) {
      const text = ["minecraft:custom_name", "minecraft:item_name", "minecraft:lore"].includes(key);
      if (text) texts.push({key, removed: false, value});
      // The name of item_name shows, but only the runtime can keep the component that conditions compare.
      if (!text || key === "minecraft:item_name") lost.add(`${java} の ${key}`);
    }
    const spec = stackSpec({kind: "item", id: java, tag: false, components: texts}, 1, false);
    if (typeof spec === "string") throw new Unsupported(spec);
    const {name: custom, lore} = spec.stack;
    const made = [
      ...(max > 1 ? [{function: "set_count", count: min === max ? max : {min, max}}] : []),
      ...(custom ? [{function: "set_name", name: custom}] : []), ...(lore?.length ? [{function: "set_lore", lore}] : []),
    ];
    return {type: "item", name, weight, ...(made.length && {functions: made})};
  };
  /** Every choice of a table that rolls once. Weights of a nested table are scaled to those around it. */
  const choices = (source: string | LootTable, outer: readonly LootFunction[], stack: readonly unknown[]): BedrockEntry[] => {
    const table = typeof source === "string" ? tables.get(source) : source;
    if (!table) throw new Unsupported(missingLootTable(String(source)));
    if (stack.includes(table)) throw new Unsupported("ルートテーブルが自分を参照している");
    const [pool, ...others] = table.pools;
    if (!pool || others.length || pool.rolls !== 1 || pool.when) throw new Unsupported("飾り壺では、条件のない 1 回だけの抽選のほかを再現できない");
    const after = [...pool.functions ?? [], ...table.functions ?? [], ...outer];
    const groups = pool.entries.map((entry): {weight: number; made: BedrockEntry[]} => {
      const weight = Math.max(0, entry.weight ?? 1);
      if (entry.when) throw new Unsupported("飾り壺では条件付きの項目を再現できない");
      if (!weight) return {weight, made: []};
      const functions = [...entry.functions ?? [], ...after];
      switch (entry.kind) {
        case "empty": return {weight, made: [{type: "empty", weight: 1}]};
        case "item": return {weight, made: [item(entry.id, 1, functions)]};
        case "table": return {weight, made: choices(entry.table, functions, [...stack, table])};
        case "unsupported": throw new Unsupported(entry.reason);
        default: throw new Unsupported(`飾り壺では項目 ${entry.kind} を再現できない`);
      }
    });
    const sums = groups.map(({made}) => made.reduce((sum, entry) => sum + entry.weight, 0));
    const scale = sums.reduce((product, sum) => product * Math.max(1, sum), 1);
    const entries = groups.flatMap(({weight, made}, i) => made.map(entry => ({...entry, weight: entry.weight * weight * (scale / sums[i]!)})));
    if (entries.some(({weight}) => weight > MAX_WEIGHT)) throw new Unsupported("飾り壺では、入れ子の重みが大きすぎて再現できない");
    return entries;
  };
  try {
    return {table: {pools: [{rolls: 1, entries: choices(id, [], [])}]}, lost: [...lost]};
  } catch (error) {
    if (error instanceof Unsupported) return error.message;
    throw error;
  }
}

/** Decide who fills each saved container. */
export function resolveSavedLoot(containers: readonly SavedLootContainer[], sources: LootSources): SavedLoot {
  const found: SavedLoot = {issues: [], runtime: [], named: [], pots: [], files: []};
  const potTables = new Map<string, {path?: string; problem?: string}>();
  const potTable = (id: string) => {
    let known = potTables.get(id);
    if (!known) {
      const made = bedrockPotTable(id, sources), path = `loot_tables/je2be/${found.files.length}.json`;
      if (typeof made === "string") known = {problem: made};
      else {
        found.files.push([path, made.table]);
        known = {path, ...(made.lost.length && {problem: `BE の表に書けず失われる: ${made.lost.join("、")}`})};
      }
      potTables.set(id, known);
    }
    return known;
  };
  for (const {dimension, pos, block, table, large} of containers) {
    const site: Site = {dimension, pos, block};
    const report = (reason: string) => { found.issues.push({kind: "loot_table", ...site, detail: `${table}（${reason}）`}); };
    const pot = block === "minecraft:decorated_pot";
    if (!sources.tables.has(table)) {
      if (!bedrockContainerTables.has(table)) report("BE にもデータパックにもないルートテーブル");
      else if (pot) found.pots.push({...site, table: `loot_tables/${table.slice("minecraft:".length)}.json`});
      continue;
    }
    if (large) { report("大きなチェストの片側の中身は入れられない"); continue; }
    const problems = earlyLootProblems(table, sources);
    if (pot) {
      const {path, problem} = potTable(table);
      if (path) found.pots.push({...site, table: path});
      if (problem) problems.unshift(problem);
    } else {
      found.runtime.push([containerLockKey(dimension, pos), table]);
      found.named.push(site);
    }
    if (problems.length) report([...new Set(problems)].join(" / "));
  }
  return found;
}

/**
 * Chunker keeps the name of the table of every container except pots. Write theirs into its output, and take out the names
 * of tables that Bedrock does not have. Pots that are not there are reported.
 */
export function writeSavedLoot(db: string, {pots, named, issues}: SavedLoot): void {
  const missing = editBlockEntities(db, [
    ...pots.map(({table, ...site}) => ({
      ...site, table, id: "DecoratedPot",
      apply: (be: NbtCompound) => {
        be.value.set("LootTable", nbt.string(table));
        be.value.set("LootTableSeed", nbt.int(0));
      },
    })),
    ...named.map(site => ({
      ...site, table: undefined,
      apply: (be: NbtCompound) => {
        for (const key of ["LootTable", "LootTableSeed"]) be.value.delete(key);
      },
    })),
  ]);
  for (const {dimension, pos, block, table} of missing) if (table !== undefined) {
    issues.push({kind: "loot_table", dimension, pos, block, detail: `${table}（変換後のワールドに飾り壺がない）`});
  }
}
