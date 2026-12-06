// 同じ入力部品（ボタン・レバー・感圧板）で同じ tick に起動するインパルスの、Java での実行順（#722）。
// Java は入力の隣を隣接更新の順（西・東・下・上・北・南）に起動し、続けて入力が付いたブロック（感圧板は下）の隣を同じ順に起動する
// （impulse-order.servers.test.ts、docs/findings/05-コマンドの意味の違い/722-impulse-order.md）。BE の実行順は揺れる。
import type { BlockState } from "@je2be/core";

type Pos = [number, number, number];

/** Java の隣接更新の順。西・東・下・上・北・南 */
const UPDATE_ORDER: readonly Pos[] = [[-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1]];
const FACING: Record<string, Pos> = {
  north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0], up: [0, 1, 0], down: [0, -1, 0],
};
const add = (a: readonly number[], b: readonly number[]): Pos => [a[0]! + b[0]!, a[1]! + b[1]!, a[2]! + b[2]!];
const same = (a: readonly number[], b: readonly number[]) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/**
 * 入力部品が強く動力を与えるブロックへの向き。入力部品でなければ undefined。
 * ボタン・レバーは付いたブロック、感圧板は下。感圧板は実測していない（Java のソースを読んだだけ、#722）。
 */
export function inputAttachment(state: BlockState | undefined): Pos | undefined {
  if (!state) return undefined;
  const { name, properties } = state;
  if (name === "minecraft:lever" || name.endsWith("_button")) {
    if (properties.face === "floor") return [0, -1, 0];
    if (properties.face === "ceiling") return [0, 1, 0];
    const facing = FACING[properties.facing ?? ""];
    return facing && [0 - facing[0], 0 - facing[1], 0 - facing[2]];
  }
  if (name.endsWith("_pressure_plate")) return [0, -1, 0];
  return undefined;
}

export interface InputHead {
  dimension: string;
  pos: Pos;
}

export interface InputGroup<T extends InputHead> {
  dimension: string;
  /** 入力部品の位置 */
  input: Pos;
  /** Java で動く順（先頭が先）。同じ入力で起動し得るインパルスが 2 個以上 */
  heads: T[];
}

/**
 * 同じ入力部品の隣、または入力が付いたブロックの隣にある、レッドストーンで動くインパルスを入力ごとにまとめ、Java の順に並べる。
 * 付いたブロックが動力を伝えるか（不透過か）は確かめない。
 */
export function inputGroups<T extends InputHead>(heads: readonly T[], blockAt: (dimension: string, pos: Pos) => BlockState | undefined): InputGroup<T>[] {
  const inputs = new Map<string, { dimension: string; input: Pos; sweep: Pos[] }>();
  const consider = (dimension: string, input: Pos, through?: Pos) => {
    const key = `${dimension} ${input.join(",")}`;
    if (inputs.has(key)) return;
    const attachment = inputAttachment(blockAt(dimension, input));
    if (!attachment) return;
    const attached = add(input, attachment);
    if (through && !same(attached, through)) return;
    inputs.set(key, { dimension, input, sweep: [...UPDATE_ORDER.map(d => add(input, d)), ...UPDATE_ORDER.map(d => add(attached, d))] });
  };
  for (const head of heads) for (const d of UPDATE_ORDER) {
    const next = add(head.pos, d);
    consider(head.dimension, next);
    for (const e of UPDATE_ORDER) consider(head.dimension, add(next, e), next);
  }
  const groups: InputGroup<T>[] = [];
  for (const { dimension, input, sweep } of inputs.values()) {
    const ranked = heads.flatMap(head => {
      if (head.dimension !== dimension) return [];
      const rank = sweep.findIndex(pos => same(pos, head.pos));
      return rank < 0 ? [] : [{ head, rank }];
    });
    if (ranked.length < 2) continue;
    groups.push({ dimension, input, heads: ranked.sort((a, b) => a.rank - b.rank).map(({ head }) => head) });
  }
  return groups;
}
