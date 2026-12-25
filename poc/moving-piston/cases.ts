// #1420 の実測で Java と BDS に置く配置。x・z は 0〜63 に収める。
export type Vec = [number, number, number];
export const directions: Record<string, Vec> = {down: [0, -1, 0], up: [0, 1, 0], north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0]};
/** BE のピストンの facing_direction。水平は Java の向きと逆の番号（対応表） */
export const bedrockFacing: Record<string, number> = {down: 0, up: 1, north: 3, south: 2, west: 5, east: 4};
export const TICKS = 26;

export interface Case {
  name: string; sticky: boolean; facing: string; base: Vec; power: Vec;
  /** 動力を入れる tick と切る tick */
  on: number; off: number;
  blocks: {at: Vec; id: string}[];
  /** 毎 tick 調べる位置。名前は、ピストンから頭の向きへ数えた距離（横は s を付ける） */
  cells: {name: string; at: Vec}[];
}
const move = (at: Vec, by: Vec, n: number): Vec => [at[0] + by[0] * n, at[1] + by[1] * n, at[2] + by[2] * n];

interface Spec {name: string; facing: string; sticky?: boolean; load: string[]; side?: string; off?: number}
const specs: Spec[] = [
  ...Object.keys(directions).flatMap((facing): Spec[] => [
    {name: `push ${facing}`, facing, load: ["iron_block", "gold_block"]},
    {name: `sticky ${facing}`, facing, sticky: true, load: ["iron_block"]},
  ]),
  {name: "empty", facing: "east", load: []},
  {name: "sticky empty", facing: "east", sticky: true, load: []},
  {name: "slime side", facing: "east", sticky: true, load: ["slime_block"], side: "gold_block"},
  {name: "carpet", facing: "east", sticky: true, load: ["red_carpet"]},
  {name: "pulse 1", facing: "east", sticky: true, load: ["iron_block"], off: 1},
  {name: "pulse 2", facing: "east", sticky: true, load: ["iron_block"], off: 2},
  {name: "pulse 3", facing: "east", sticky: true, load: ["iron_block"], off: 3},
  {name: "blocked", facing: "east", load: ["obsidian"]},
];

export const cases: Case[] = specs.map((spec, i) => {
  const base: Vec = [8 + (i % 4) * 14, -40, 6 + Math.floor(i / 4) * 11], by = directions[spec.facing]!, side: Vec = [0, 0, 1];
  const blocks = spec.load.map((id, n) => ({at: move(base, by, n + 1), id}));
  if (spec.side) blocks.push({at: move(move(base, by, 1), side, 1), id: spec.side});
  const cells = Array.from({length: spec.load.length + 3}, (_, n) => ({name: String(n), at: move(base, by, n)}));
  if (spec.side) cells.push(...[1, 2].map(n => ({name: `s${n}`, at: move(move(base, by, n), side, 1)})));
  return {name: spec.name, sticky: !!spec.sticky, facing: spec.facing, base, power: move(base, by, -1), on: 0, off: spec.off ?? 12, blocks, cells};
});

export type Load = [id: string, states?: Record<string, string | number | boolean>];
/** 種類を読む実験で動かすブロックと、比べる基準の構造物。最後の2つは種類が同じで状態が違う */
export const identified: Load[] = [
  ["iron_block"], ["gold_block"], ["stone"], ["glass"], ["red_carpet"], ["slime"], ["oak_log", {pillar_axis: "x"}], ["oak_log", {pillar_axis: "z"}],
];
/** 基準の構造物が持つピストンの位置（ブロックから見た位置） */
export const referenceOffset: Vec = [0, -14, 0];
