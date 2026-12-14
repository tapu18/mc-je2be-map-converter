import type { Predicate } from "../../runtime/predicates.ts";

/** An integer, a uniform range with both ends included, or a binomial distribution. Fractions are settled at conversion. */
export type LootNumber = number | {min: number; max: number} | {n: number; p: number};
/** NBT values are held as `serializeStorage` strings, as a data pack reaches the game as JSON. */
export type LootFunction = {when?: Predicate} & (
  | {kind: "count"; count: LootNumber; add?: true}
  | {kind: "set"; components: string; blocks?: Record<string, string[]>; remove?: string[]}
  | {kind: "data"; tag: string}
  | {kind: "lore"; lines: string; mode: LoreMode; offset?: number; size?: number});
export type LoreMode = "append" | "insert" | "replace_all" | "replace_section";
export type LootEntry = {when?: Predicate; weight?: number; functions?: LootFunction[]} & (
  | {kind: "item"; id: string}
  | {kind: "empty"}
  | {kind: "table"; table: string | LootTable}
  | {kind: "alternatives" | "group" | "sequence"; children: LootEntry[]}
  /** Choosing it fails the command, as what Java would deliver is unknown. */
  | {kind: "unsupported"; reason: string});
export interface LootPool {rolls: LootNumber; entries: LootEntry[]; functions?: LootFunction[]; when?: Predicate}
/** A table as the runtime evaluates it for `loot … loot <table>` (#894). */
export interface LootTable {pools: LootPool[]; functions?: LootFunction[]}

/** Every condition of a table and the tables it names, for the converter's shared-state analysis. */
export function lootConditions(id: string, tables: ReadonlyMap<string, LootTable>): Predicate[] {
  const found: Predicate[] = [], seen = new Set<string>();
  const add = (part: {when?: Predicate; functions?: LootFunction[]}) => {
    for (const {when} of [part, ...part.functions ?? []]) if (when) found.push(when);
  };
  const entry = (value: LootEntry): void => {
    add(value);
    if ("children" in value) value.children.forEach(entry);
    else if (value.kind === "table") table(value.table);
  };
  const table = (value: string | LootTable): void => {
    if (typeof value === "string") {
      const named = seen.has(value) ? undefined : tables.get(value);
      seen.add(value);
      if (named) table(named);
      return;
    }
    add(value);
    for (const pool of value.pools) { add(pool); pool.entries.forEach(entry); }
  };
  table(id);
  return found;
}
