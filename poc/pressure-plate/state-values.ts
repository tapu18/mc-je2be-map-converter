import type { MappingTables } from "@je2be/core";

type Value = string | number | boolean;
export type BlockStateValues = Record<string, Record<string, Value[]>>;

/**
 * Per BE state name, the values that BE has and no row of the block table has for the same BE block, with the blocks (#1512).
 * A block with such a value reads back as "no Java block mapping".
 */
export function unmappedStateValues(tables: Pick<MappingTables, "blocks">, states: BlockStateValues): Record<string, {values: Value[]; blocks: string[]}[]> {
  const rows = new Map<string, MappingTables["blocks"][number]["bedrock"]["states"][]>();
  for (const {bedrock} of tables.blocks) rows.set(bedrock.id, [...(rows.get(bedrock.id) ?? []), bedrock.states]);
  const found: Record<string, Map<string, {values: Value[]; blocks: string[]}>> = {};
  for (const [id, list] of rows) {
    for (const [name, values] of Object.entries(states[id] ?? {})) {
      const missing = values.filter(value => list.every(row => Object.hasOwn(row, name) && row[name] !== value));
      if (!missing.length) continue;
      const groups = found[name] ??= new Map(), key = JSON.stringify(missing);
      if (!groups.has(key)) groups.set(key, {values: missing, blocks: []});
      groups.get(key)!.blocks.push(id.replace("minecraft:", ""));
    }
  }
  return Object.fromEntries(Object.entries(found).sort(([a], [b]) => a < b ? -1 : 1).map(([name, groups]) =>
    [name, [...groups.values()].map(group => ({...group, blocks: group.blocks.sort()}))]));
}
