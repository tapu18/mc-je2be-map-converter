// 同じチャンクの常時実行のリピートの、Java での実行順（#1135）。
// Java は保存した block_ticks の並びで毎 tick 動かす。BE は同じ tick に動くリピートの順を tick ごとに入れ替える
// （repeat-order.servers.test.ts、docs/findings/05-コマンドの意味の違い/1135-repeat-order.md）。
import { child, type NbtCompound } from "@je2be/core";

type Pos = readonly [number, number, number];

/**
 * `heads` を Java で動く順に並べる。すべて同じチャンクの常時実行のリピートであること。
 * 予約が保存されていないものは順がわからないので除く。予約の時刻がそろわなければ、動き出しの順を確かめていないので並べない。
 */
export function savedRepeatOrder<T extends { pos: Pos }>(chunk: NbtCompound | undefined, heads: readonly T[]): T[] {
  const ticks = chunk && child(chunk, "block_ticks");
  if (ticks?.type !== "list") return [];
  const saved = new Map<string, { rank: number; time: unknown }>();
  for (const [rank, tick] of ticks.value.entries()) {
    if (child(tick, "i")?.value !== "minecraft:repeating_command_block") continue;
    const at = ["x", "y", "z"].map(axis => child(tick, axis)?.value).join(",");
    if (!saved.has(at)) saved.set(at, { rank, time: child(tick, "t")?.value });
  }
  const known = heads.flatMap(head => {
    const tick = saved.get(head.pos.join(","));
    return tick ? [{ head, ...tick }] : [];
  });
  if (new Set(known.map(({ time }) => time)).size !== 1) return [];
  return known.sort((a, b) => a.rank - b.rank).map(({ head }) => head);
}
