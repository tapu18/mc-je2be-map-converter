import { predicateProblems, type Predicate } from "../../runtime/predicates.ts";

/** An integer, a uniform range with both ends included, or a binomial distribution. Fractions are settled at conversion. */
export type LootNumber = number | {min: number; max: number} | {n: number; p: number};
/** A number that keeps its fraction. The range includes the lower end only. */
export type LootFraction = number | {from: number; to: number};
/** NBT values are held as `serializeStorage` strings, as a data pack reaches the game as JSON. */
export type LootFunction = {when?: Predicate} & (
  | {kind: "count"; count: LootNumber; add?: true}
  | {kind: "set"; components: string; blocks?: Record<string, string[]>; remove?: string[]}
  /** Merge into a component that is a compound: `custom_data` unless named. */
  | {kind: "data"; tag: string; component?: string}
  /** Lore as serialized by #894. */
  | {kind: "lore"; lines: string; mode: ListMode; offset?: number; size?: number}
  /** Edit a component that is a list, or the list in one of its fields. */
  | {kind: "list"; component: string; field?: string; lines: string; mode: ListMode; offset?: number; size?: number}
  /** Set or raise levels. Java turns a book into an enchanted book here. */
  | {kind: "enchant"; levels: Record<string, LootNumber>; add?: true}
  /** The part of the durability that is left, from 0 to 1. */
  | {kind: "durability"; left: LootFraction; add?: true});
export type ListMode = "append" | "insert" | "replace_all" | "replace_section";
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
export function lootConditions(id: string, tables: ReadonlyMap<string, LootTable>): Predicate[] { return visitLoot(id, tables).conditions; }

/** The Java IDs of the items a table can give. */
export function lootItems(id: string, tables: ReadonlyMap<string, LootTable>): Set<string> { return visitLoot(id, tables).items; }

/** Everything a table reaches: items, conditions, entries that cannot be rolled, and the tables by ID, in the order found. */
function visitLoot(id: string, tables: ReadonlyMap<string, LootTable>): {conditions: Predicate[]; unsupported: string[]; names: Set<string>; items: Set<string>} {
  const items = new Set<string>(), unsupported: string[] = [], found: Predicate[] = [], seen = new Set<string>();
  const add = (part: {when?: Predicate; functions?: LootFunction[]}) => {
    for (const {when} of [part, ...part.functions ?? []]) if (when) found.push(when);
  };
  const entry = (value: LootEntry): void => {
    add(value);
    if (value.kind === "unsupported") unsupported.push(value.reason);
    if (value.kind === "item") {
      items.add(value.id);
      // `set_enchantments` turns it into the other one.
      if (value.id === "minecraft:book") items.add("minecraft:enchanted_book");
    }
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
  return {conditions: found, unsupported, names: seen, items};
}

/** Whether a condition can change between the load of a container and the moment a player opens it. */
function changes(p: Predicate, predicates: ReadonlyMap<string, Predicate>): boolean {
  switch (p.kind) {
    case "all": case "any": return p.terms.some(term => changes(term, predicates));
    case "not": return changes(p.term, predicates);
    case "reference": { const named = predicates.get(p.name); return !named || changes(named, predicates); }
    case "location": return p.location.block !== undefined || p.location.fluid !== undefined;
    case "random": return false;
    default: return true;
  }
}

/** Why a container that is filled on load, without a player, can hold something else than in Java (#1132). */
export function earlyLootProblems(id: string, {tables, predicates, problems}: {
  tables: ReadonlyMap<string, LootTable>; predicates: ReadonlyMap<string, Predicate>; problems: ReadonlyMap<string, readonly string[]>;
}): string[] {
  const {conditions, unsupported, names} = visitLoot(id, tables);
  const unread = conditions.flatMap(condition => predicateProblems(condition, predicates));
  return [...new Set([
    ...[...names].flatMap(name => tables.has(name) ? problems.get(name) ?? [] : [`ルートテーブル ${name} がない`]), ...unsupported,
    ...unread.map(reason => `条件を評価できない: ${reason}`),
    ...(!unread.length && conditions.some(condition => changes(condition, predicates)) ? ["開けた時のプレイヤーや状態を見る条件を、容器が読み込まれた時に決める"] : []),
  ])];
}
