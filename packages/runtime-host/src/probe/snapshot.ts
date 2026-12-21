import { world } from "@minecraft/server";
import type { NbtTag } from "@je2be/core/host";
import type { SnapshotConfig } from "../../../bridge/src/probe-contract.ts";

/**
 * JSON replacer for NBT. Compounds are Maps, numeric arrays are typed arrays (JSON would write an index object that
 * nbtToPlain reads as []) and longs are bigints (JSON throws). Arrays become plain arrays and bigints decimal strings,
 * which nbtToPlain writes unchanged (#584).
 */
export const encodeNbt = (_key: string, value: unknown): unknown => value instanceof Map ? {entries: [...value]}
  : typeof value === "bigint" ? String(value)
  : ArrayBuffer.isView(value) ? Array.from(value as unknown as ArrayLike<number | bigint>, v => typeof v === "bigint" ? String(v) : v)
  : value;

/** Write the observed scores and storage as one console line. */
export function report(config: SnapshotConfig, storage: {get(id: string): NbtTag | undefined}, extra: object = {}): void {
  const scores = Object.fromEntries(config.scores.map(id => {
    const rows = world.scoreboard.getObjective(id)?.getScores() ?? [];
    return [id, Object.fromEntries(rows.map(row => [row.participant.displayName, row.score]))];
  }));
  const values = Object.fromEntries(config.storage.map(id => [id, storage.get(id)]));
  console.warn(config.mark + JSON.stringify({scores, storage: values, ...extra}, encodeNbt));
}
