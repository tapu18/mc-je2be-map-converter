import type { BlockReadMappings } from "./mappings.ts";

// The reverse block table that scripts/data.js carries for the runtime's block reads (#1069).
// Written as an object literal, the full table is 7.3 MB and about 107,000 objects that the script engine builds
// when the module loads. This form keeps the values in one pool and each BE ID's rows in one string, which the
// runtime decodes only for the BE IDs that it reads.

type StateValue = string | number | boolean;
export type BlockReadRow = BlockReadMappings[string][number];

/** The compact form of `BlockReadMappings`. Indexes are base 36, separated by commas. */
export interface CompactBlockReads {
  /** State names, state values and Java IDs. */
  pool: StateValue[];
  /** State sets as name and value indexes into the pool, alternating. */
  states: string[];
  /** Per BE ID, its rows as the indexes of the BE states, the Java ID in the pool and the Java states. */
  rows: Record<string, string>;
  /**
   * Only the BE IDs to which the conditions' Java blocks map. Every other BE block reads as a block that is none of
   * them, instead of as a block without a Java mapping.
   */
  partial?: true;
}

export type BlockReadTable = BlockReadMappings | CompactBlockReads;

/** A Java block that the partial table left out. It matches no condition's ID. */
export const OTHER_JAVA_BLOCK = "";

export function isCompactBlockReads(table: BlockReadTable): table is CompactBlockReads {
  return Array.isArray((table as Partial<CompactBlockReads>).pool) && typeof (table as Partial<CompactBlockReads>).rows === "object";
}

/** The BE IDs that a reverse read of these Java IDs can observe, with the other Java blocks that share them. */
export function bedrockIdsReading(table: BlockReadMappings, javaIds: ReadonlySet<string>): Set<string> {
  const ids = new Set<string>();
  for (const [id, rows] of Object.entries(table)) if (rows.some(row => javaIds.has(row[1]))) ids.add(id);
  return ids;
}

/** Compact the table, keeping all rows of the given BE IDs, or of every BE ID. */
export function compactBlockReads(table: BlockReadMappings, bedrockIds?: ReadonlySet<string>): CompactBlockReads {
  const pool: StateValue[] = [], poolIndex = new Map<string, number>();
  const value = (v: StateValue) => {
    const key = typeof v + ":" + String(v);
    let index = poolIndex.get(key);
    if (index === undefined) poolIndex.set(key, index = pool.push(v) - 1);
    return index.toString(36);
  };
  const states: string[] = [], stateIndex = new Map<string, number>();
  const stateSet = (s: Record<string, StateValue>) => {
    const encoded = Object.entries(s).flatMap(([k, v]) => [value(k), value(v)]).join(",");
    let index = stateIndex.get(encoded);
    if (index === undefined) stateIndex.set(encoded, index = states.push(encoded) - 1);
    return index.toString(36);
  };
  const rows: Record<string, string> = {};
  for (const [id, list] of Object.entries(table)) {
    if (bedrockIds && !bedrockIds.has(id)) continue;
    rows[id] = list.map(([bedrock, javaId, java]) => [stateSet(bedrock), value(javaId), stateSet(java)].join(",")).join(",");
  }
  return {pool, states, rows, ...(bedrockIds && {partial: true as const})};
}

export interface BlockReadLookup {
  /** The rows of a BE ID, decoded on the first call. */
  rows(bedrockId: string): readonly BlockReadRow[] | undefined;
  /** Whether BE IDs without rows are blocks that no condition names. */
  partial: boolean;
}

export function blockReadLookup(table: BlockReadTable | undefined): BlockReadLookup {
  if (!table) return {rows: () => undefined, partial: false};
  if (!isCompactBlockReads(table)) return {rows: id => Object.hasOwn(table, id) ? table[id] : undefined, partial: false};
  const {pool, states, rows} = table;
  const decoded: (Record<string, StateValue> | undefined)[] = [];
  const stateSet = (index: number) => {
    let set = decoded[index];
    if (!set) {
      set = {};
      const parts = states[index]!.split(",");
      if (parts[0] !== "") for (let i = 0; i < parts.length; i += 2) set[pool[parseInt(parts[i]!, 36)] as string] = pool[parseInt(parts[i + 1]!, 36)]!;
      decoded[index] = set;
    }
    return set;
  };
  return {
    partial: !!table.partial,
    rows(id) {
      const encoded = Object.hasOwn(rows, id) ? rows[id] : undefined;
      if (encoded === undefined) return undefined;
      const parts = encoded.split(",").map(part => parseInt(part, 36));
      const result: BlockReadRow[] = [];
      for (let i = 0; i < parts.length; i += 3) {
        result.push([stateSet(parts[i]!), pool[parts[i + 1]!] as string, stateSet(parts[i + 2]!) as Record<string, string>]);
      }
      return result;
    },
  };
}
