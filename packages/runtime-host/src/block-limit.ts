import { BEDROCK_BLOCK_LIMIT } from "@je2be/core/host";
import type { Properties } from "./persistence.ts";

// Java's `max_block_modifications` (#1016). Bedrock's own limit is fixed, so the pack keeps the value of the world.

const PROPERTY = "je2be:max_block_modifications";
let limit = BEDROCK_BLOCK_LIMIT;
let saved = limit;

export const blockLimit = (): number => limit;
/** Kept in memory, because a command block cannot write a world property. `saveBlockLimit` follows in the same tick. */
export function changeBlockLimit(value: number): void { limit = value; }
export function restoreBlockLimit(properties: Properties, initial = BEDROCK_BLOCK_LIMIT): void {
  const stored = properties.get(PROPERTY);
  limit = saved = typeof stored === "string" ? Number(stored) : initial;
}
export function saveBlockLimit(properties: Properties): void {
  if (limit === saved) return;
  properties.set(PROPERTY, String(limit));
  saved = limit;
}
