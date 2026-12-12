import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** UUID of the concatenated seed parts, hashed one by one so that large pack data is not copied into one string. */
export function stableUuid(...seed: string[]): string {
  const hash = createHash("sha256");
  for (const part of seed) hash.update(part);
  const h = hash.digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

interface PackReference { pack_id: string; version: number[] }

export function registerWorldPack(worldDir: string, kind: "behavior" | "resource", ref: PackReference, previous?: string) {
  const path = join(worldDir, `world_${kind}_packs.json`);
  const refs = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as PackReference[] : [];
  writeFileSync(path, JSON.stringify([...refs.filter(r => r.pack_id !== ref.pack_id && r.pack_id !== previous), ref], null, 2));
}
