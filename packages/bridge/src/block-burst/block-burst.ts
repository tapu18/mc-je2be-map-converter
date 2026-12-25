// 小さい範囲の clone・fill を約760行続ける関数を、毎 tick の関数からボタンで呼ぶシナリオ（#1511）。
//
// 奥行き 20 の部屋の断面（16×16）を 90 度回す。断面の 4 か所の組ごとに、列を 5 回の clone（1 回は退避）で入れ替え、
// 階段の向きと上下を fill … replace で直す。床と壁のボタンの向きも 1 段ずつ回す。床のボタンの facing は BE の状態に残らないので、
// パックが覚えた向きで選ぶ経路（#1341）も通る。途中で止まるか順序が崩れると、断面の並びとスコアが Java と変わる。
import type { PlaytestButton } from "../playtest.ts";
import type { Checkpoint, RepresentativeMap } from "../representative-map/run.ts";
import type { Vec3 } from "../scenario/types.ts";

const SIZE = 16;
const [west, bottom, north] = [20, -50, 20];
const east = west + 19;
const top = bottom + SIZE - 1, south = north + SIZE - 1;
const walk = -60;
/** 部屋の外の退避場所。 */
const spare = "20 -30 20 39 -30 20";
/** 床のボタンの列、壁のボタンの列（南北の壁に挟む）。 */
const floorPad = `${west} -56 24 ${east} -56 24`, wallPad = `${west} -55 28 ${east} -55 28`;
const facings = ["south", "east", "north", "west"] as const;

const row = (i: number, j: number) => `${west} ${bottom + i} ${north + j} ${east} ${bottom + i} ${north + j}`;
const corner = (i: number, j: number) => `${west} ${bottom + i} ${north + j}`;
const stairs = (id: string, facing: string, half: string) => `minecraft:${id}[facing=${facing},half=${half}]`;

/** 断面の 4 か所の組。(i, j) → (j, 15 - i) と回る。 */
const groups = Array.from({ length: SIZE / 2 }, (_, i) => Array.from({ length: SIZE / 2 }, (_, j) => [i, j] as const)).flat()
  .map(([i, j]) => [[i, j], [j, SIZE - 1 - i], [SIZE - 1 - i, SIZE - 1 - j], [SIZE - 1 - j, i]] as const);

const rotate = groups.flatMap(([a, b, c, d], index) => {
  const turned = (from: string, to: string) => `fill ${row(...a)} ${to} replace ${from}`;
  const old = facings[index % 4]!, next = facings[(index + 1) % 4]!;
  return [
    `clone ${row(...d)} 20 -30 20 replace force`,
    `clone ${row(...c)} ${corner(...d)} replace force`,
    `clone ${row(...b)} ${corner(...c)} replace force`,
    `clone ${row(...a)} ${corner(...b)} replace force`,
    `clone ${spare} ${corner(...a)} replace force`,
    turned(stairs("stone_brick_stairs", "north", "bottom"), stairs("tuff_brick_stairs", "north", "bottom")),
    turned(stairs("stone_brick_stairs", "north", "top"), stairs("stone_brick_stairs", "north", "bottom")),
    turned(stairs("stone_brick_stairs", "south", "top"), stairs("stone_brick_stairs", "north", "top")),
    turned(stairs("stone_brick_stairs", "south", "bottom"), stairs("stone_brick_stairs", "south", "top")),
    turned(stairs("tuff_brick_stairs", "north", "bottom"), stairs("stone_brick_stairs", "south", "bottom")),
    `fill ${floorPad} minecraft:stone_button[face=floor,facing=${next}] replace minecraft:stone_button[face=floor,facing=${old}]`,
    index % 2
      ? `fill ${wallPad} minecraft:stone_button[face=wall,facing=north] replace minecraft:stone_button[face=wall,facing=south]`
      : `fill ${wallPad} minecraft:stone_button[face=wall,facing=south] replace minecraft:stone_button[face=wall,facing=north]`,
  ];
});
/** 1 回の呼び出しの行数。 */
export const rotateLines = rotate.length;

const functions: Record<string, string[]> = {
  "bb:tick": ["execute if score #press bb matches 1.. run function bb:press"],
  "bb:press": [
    "scoreboard players operation #times bb = #press bb",
    "scoreboard players set #press bb 0",
    "function bb:rotate",
    "execute if score #times bb matches 2.. run function bb:rotate",
    "execute if score #times bb matches 3.. run function bb:rotate",
    ...facings.map((facing) => `execute store success score #${facing} bb if block 22 -56 24 minecraft:stone_button[face=floor,facing=${facing}]`),
    // 落ちるブロックの NBT を読む条件があると、パックは書いた範囲の落ちるブロックも覚える（#1423）。
    "execute if entity @e[type=minecraft:falling_block,nbt={BlockState:{Name:\"minecraft:sand\"}}] run scoreboard players add #falling bb 1",
    "scoreboard players add #done bb 1",
  ],
  "bb:rotate": [...rotate, "scoreboard players add #rotated bb 1"],
};

const setup = [
  // 断面のどの向きにも対称でないように、段ごとの色と、偏った位置の階段・柱を置く。
  ...["white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray", "light_gray", "cyan", "purple", "blue", "brown", "green", "red", "black"]
    .map((color, i) => `fill ${west} ${bottom + i} ${north} ${east} ${bottom + i} ${south} minecraft:${color}_concrete`),
  `fill ${west} ${bottom} ${north} ${east} ${top} ${north} minecraft:oak_planks`,
  `fill ${west} ${bottom + 1} ${north + 2} ${east} ${bottom + 1} ${south} ${stairs("stone_brick_stairs", "north", "bottom")}`,
  `fill ${west} ${bottom + 5} ${north + 4} ${east} ${bottom + 5} ${south} ${stairs("stone_brick_stairs", "south", "top")}`,
  `fill ${west} ${bottom + 9} ${north + 1} ${east} ${bottom + 9} ${north + 9} ${stairs("stone_brick_stairs", "south", "bottom")}`,
  `fill ${west} ${bottom + 12} ${north + 6} ${east} ${bottom + 12} ${south} ${stairs("stone_brick_stairs", "north", "top")}`,
  `fill ${west + 3} ${bottom} ${north + 11} ${west + 3} ${top} ${north + 11} minecraft:gold_block`,
  `fill ${west} -57 24 ${east} -57 24 minecraft:smooth_stone`,
  `fill ${west} -55 27 ${east} -55 27 minecraft:smooth_stone`,
  `fill ${west} -55 29 ${east} -55 29 minecraft:smooth_stone`,
  ...facings.map((facing, i) => `setblock ${22 + i * 4} -56 24 minecraft:stone_button[face=floor,facing=${facing}]`),
  `setblock 22 -55 28 minecraft:stone_button[face=wall,facing=north]`,
  `setblock 27 -55 28 minecraft:stone_button[face=wall,facing=south]`,
];

/** `calls` 回の回転を同じ tick に行う。`presses` 回ボタンを押す。 */
export function blockBurstMap(calls: 1 | 3, presses = 1): RepresentativeMap {
  const pos: Vec3 = [4, walk, 4];
  const button: PlaytestButton = { label: "回す", pos: [4, walk, 5], facing: "south" };
  const observe: Checkpoint["observe"] = {
    scores: ["bb"],
    blocks: [
      ...[west, west + 3].map((x): { from: Vec3; to: Vec3 } => ({ from: [x, bottom, north], to: [x, top, south] })),
      { from: [west, -30, 20], to: [east, -30, 20] },
      { from: [west, -55, 28], to: [east, -55, 28] },
    ],
  };
  const required = ["scores.bb", "blocks"];
  return {
    spawn: [6, walk, 8],
    setup: ["scoreboard objectives add bb dummy", "scoreboard players set #press bb 0", ...setup],
    sections: [{
      id: "block-burst",
      bounds: { from: [2, -61, 2], to: [50, -20, 50] },
      setup: [],
      datapack: { functions, functionTags: { "minecraft:tick": { values: ["bb:tick"] } } },
      commandBlocks: [{ pos, kind: "impulse", facing: "north", alwaysActive: false, command: `scoreboard players set #press bb ${calls}` }],
      buttons: [button],
      start: { id: "before", observe, required },
      steps: Array.from({ length: presses }, (_, i) => [
        { button, ticks: 25 }, { ticks: 10 }, ...i < presses - 1 ? [{ checkpoint: { id: `press-${i + 1}`, observe, required } }] : [],
      ]).flat(),
      finish: { id: "after", observe, required },
    }],
  };
}
