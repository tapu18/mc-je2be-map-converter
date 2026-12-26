import { nbtToPlain, parseSnbt } from "@je2be/core";
import { readGzipNbt } from "@je2be/converter";
import { join } from "node:path";
import type { JavaServer } from "../java.ts";
import type { PlayerState, Vec3 } from "./types.ts";

export async function observeJavaPlayers(java: JavaServer, names: string[]): Promise<Record<string, PlayerState>> {
  const out: Record<string, PlayerState> = {};
  for (const name of names) {
    const response = await java.exec(`data get entity ${name}`);
    const text = response.split(" has the following entity data: ")[1];
    if (!text) throw new Error(`Player observation failed: ${response}`);
    const data = nbtToPlain(parseSnbt(text)) as {Inventory: {id: string; count?: number; Count?: number}[]; XpLevel: number; SpawnX?: number; SpawnY?: number; SpawnZ?: number; respawn?: {pos: Vec3}};
    if (!Number.isInteger(data.XpLevel) || !Array.isArray(data.Inventory)) throw new Error(`Invalid player state for ${name}`);
    const query = await java.exec(`experience query ${name} points`);
    const points = / has (\d+) experience points/.exec(query)?.[1];
    if (points === undefined) throw new Error(`Experience observation failed: ${query}`);
    const inventory: Record<string, number> = {};
    for (const item of data.Inventory) inventory[item.id] = (inventory[item.id] ?? 0) + (item.count ?? item.Count ?? 1);
    out[name] = {inventory: Object.fromEntries(Object.entries(inventory).sort()), level: data.XpLevel, points: Number(points), spawn: data.respawn?.pos ?? (data.SpawnX === undefined ? null : [data.SpawnX, data.SpawnY!, data.SpawnZ!])};
  }
  return out;
}

export async function observeJavaWorldSpawn(java: JavaServer): Promise<Vec3> {
  await java.dump({});
  const root = nbtToPlain(readGzipNbt(join(java.worldDirectory, "level.dat"))) as {Data: {spawn?: {pos: Vec3}; SpawnX: number; SpawnY: number; SpawnZ: number}};
  const pos = root.Data.spawn?.pos ?? [root.Data.SpawnX, root.Data.SpawnY, root.Data.SpawnZ];
  if (pos.length !== 3 || !pos.every(Number.isFinite)) throw new Error("Missing Java world spawn coordinates");
  return pos;
}
