// 1 tick の中で、コマンドブロックの4本のチェーン・関数タグ・複数エンティティの走査・マクロ・schedule が同じ状態を順に書き換える統合シナリオ（#1135）。
//
// 開始ボタンが #go を立てると、tick 関数が #run を立てる。4本のリピートは #run だけを見て動くため、両版とも
// 「tick 関数 → 予約した関数 → コマンドブロック」を1拍として8拍動き、tick 関数が #run を下ろして自分で止まる。
// BE はコマンドブロックがランタイムの tick より先に動くが、拍の境目は #run が決めるので、開始の tick のずれは結果に出ない。
//
// 順序の崩れは次の値に残る。#hash は「31倍して足す」非可換な混合で、各段が前の段の書き込みを混ぜる。
// storage の trace は各段の時点の値を順に記録する。
import type { PlaytestButton } from "../playtest.ts";
import type { Checkpoint, RepresentativeMap, Section } from "../representative-map/run.ts";
import type { ScenarioCommandBlock, Vec3 } from "../scenario/types.ts";

/** コマンドブロックが動く拍数。その次の tick で tick 関数が止める。 */
export const BEATS = 8;
const floor = -61;
const walk = floor + 1;
const button: PlaytestButton = { label: "開始", pos: [4, walk, 5], facing: "south" };

const run = "if score #run ct matches 1";
const at = (pos: Vec3) => pos.join(" ");
/** 段の印を trace に足し、その時点の値を記録する。 */
const record = (from: string, ...values: [name: string, holder: string, objective?: string][]) => [
  `data modify storage ct:state trace append value {from:"${from}"}`,
  ...values.map(([name, holder, objective = "ct"]) =>
    `execute store result storage ct:state trace[-1].${name} int 1 run scoreboard players get ${holder} ${objective}`),
];
const mix = (holder: string, objective = "ct") => [
  `scoreboard players operation #in ct = ${holder} ${objective}`,
  "function ct:mix",
];
const near = "positioned 12.5 -60 10.5 as @e[type=minecraft:armor_stand,tag=ct_unit,sort=nearest";

const functions: Record<string, string[]> = {
  "ct:mix": [
    "scoreboard players operation #hash ct *= #31 ct",
    "scoreboard players operation #hash ct += #in ct",
    "scoreboard players operation #hash ct %= #mod ct",
  ],

  // ---- #minecraft:tick の1本目：状態機械 ----
  "ct:tick/main": [
    "execute if score #go ct matches 1 run function ct:start",
    `execute unless score #run ct matches 1 run return 0`,
    `execute if score #beat ct matches ${BEATS}.. run return run function ct:stop`,
    "scoreboard players add #beat ct 1",
    // 前の拍のコマンドブロックの結果を取り込む。
    ...mix("#n", "ct_native"),
    "execute store result score #bus ct run data get storage ct:bus total",
    ...mix("#bus"),
    ...mix("#kills"),
    "execute store result score #tap ct run data get storage ct:tap last",
    ...mix("#tap"),
    ...record("main", ["beat", "#beat"], ["phase", "#phase"], ["hash", "#hash"], ["native", "#n", "ct_native"], ["bus", "#bus"], ["kills", "#kills"], ["tap", "#tap"]),
    "execute store result storage ct:state args.phase int 1 run scoreboard players get #phase ct",
    "execute store result score #next ct run function ct:dispatch with storage ct:state args",
    "scoreboard players operation #phase ct = #next ct",
  ],
  "ct:start": [
    "scoreboard players set #go ct 2",
    "scoreboard players set #run ct 1",
  ],
  "ct:stop": [
    "scoreboard players set #run ct 0",
    ...record("stop", ["hash", "#hash"], ["alive", "#alive"]),
    "data modify storage ct:state done set value 1b",
    `setblock 4 ${walk} 14 minecraft:emerald_block`,
  ],
  "ct:dispatch": ["$return run function ct:phase/$(phase)"],
  // 返り値が次の段階。
  "ct:phase/0": [
    "scoreboard players set #damage ct 2",
    "execute if score #hot ct matches 3.. run return 1",
    "return 0",
  ],
  "ct:phase/1": [
    "scoreboard players set #damage ct 4",
    "execute if score #kills ct matches 2.. run return run function ct:reinforce",
    "return 1",
  ],
  "ct:phase/2": [
    "scoreboard players operation #damage ct = #alive ct",
    "scoreboard players operation #damage ct %= #5 ct",
    "execute if score #alive ct matches ..9 run return 1",
    "return 2",
  ],
  "ct:reinforce": [
    ...[0, 1, 2].map((i) => `summon minecraft:armor_stand ${30 + i}.5 ${walk} 10.5 {Tags:["ct_unit","ct_new"]}`),
    "scoreboard players set @e[type=minecraft:armor_stand,tag=ct_new] ct_hp 11",
    "scoreboard players set @e[type=minecraft:armor_stand,tag=ct_new] ct_act 0",
    "tag @e[type=minecraft:armor_stand,tag=ct_new] remove ct_new",
    "return 2",
  ],

  // ---- #minecraft:tick の2本目：全ユニットの走査 ----
  "ct:tick/scan": [
    `execute unless score #run ct matches 1 run return 0`,
    "scoreboard players set #index ct 0",
    `execute ${near}] at @s run function ct:unit/step`,
    "execute store result score #alive ct if entity @e[type=minecraft:armor_stand,tag=ct_unit]",
    "execute store result score #hot ct if entity @e[type=minecraft:armor_stand,tag=ct_unit,tag=ct_hot]",
    // 直前に書いたスコアで、委譲した tag が対象を選ぶ。前の拍と符号が変わるため、投影の漏れは次の行の数に出る。
    "scoreboard players operation #sign ct *= #-1 ct",
    "execute as @e[type=minecraft:armor_stand,tag=ct_unit] run scoreboard players operation @s ct_low = @s ct_hp",
    "execute as @e[type=minecraft:armor_stand,tag=ct_unit] run scoreboard players operation @s ct_low *= #sign ct",
    "tag @e[type=minecraft:armor_stand,tag=ct_unit] remove ct_weak",
    "tag @e[type=minecraft:armor_stand,tag=ct_unit,scores={ct_low=-5..5}] add ct_weak",
    "scoreboard players add @e[type=minecraft:armor_stand,tag=ct_unit] ct_low 100",
    "tag @e[type=minecraft:armor_stand,tag=ct_unit,scores={ct_low=104..}] add ct_weak",
    "execute store result score #weak ct if entity @e[type=minecraft:armor_stand,tag=ct_unit,tag=ct_weak]",
    ...mix("#weak"),
    ...record("scan", ["hash", "#hash"], ["alive", "#alive"], ["hot", "#hot"], ["weak", "#weak"]),
  ],
  "ct:unit/step": [
    "scoreboard players add #index ct 1",
    // 前のユニットまでの #hash を使うため、走査の順が結果に出る。
    "scoreboard players operation #roll ct = #hash ct",
    "scoreboard players operation #roll ct += #index ct",
    "scoreboard players operation #roll ct %= #5 ct",
    "execute store result score @s ct_act run function ct:unit/decide",
    "execute if score @s ct_act matches 1 run tag @s add ct_hot",
    "execute if score @s ct_act matches 2 run tp @s ~ ~ ~1",
    // tp の後の位置の床を読む。
    "execute at @s if block ~ ~-1 ~ minecraft:gold_block run scoreboard players operation @s ct_hp -= #damage ct",
    "execute if entity @s[tag=ct_hot] run scoreboard players remove @s ct_hp 1",
    ...mix("@s", "ct_hp"),
    "execute if score @s ct_hp matches ..0 run function ct:unit/die",
  ],
  "ct:unit/decide": [
    "execute if entity @s[tag=ct_hot] run return 2",
    "execute if score #roll ct matches 0..1 run return 1",
    "execute if score #roll ct matches 2 run return 2",
    "return 0",
  ],
  "ct:unit/die": [
    "scoreboard players add #kills ct 1",
    "data modify storage ct:state dead append value {}",
    "execute store result storage ct:state dead[-1].index int 1 run scoreboard players get #index ct",
    "execute store result storage ct:state dead[-1].beat int 1 run scoreboard players get #beat ct",
    "kill @s",
  ],

  // ---- #minecraft:tick の3本目：盤面と次の拍への入力 ----
  "ct:tick/tail": [
    `execute unless score #run ct matches 1 run return 0`,
    "scoreboard players operation #slot ct = #hash ct",
    "scoreboard players operation #slot ct %= #5 ct",
    "execute store result storage ct:state args.slot int 1 run scoreboard players get #slot ct",
    "execute store result storage ct:state args.x int 1 run scoreboard players operation #slot ct += #beat ct",
    'data modify storage ct:state args.mood set value "cold"',
    'execute if score #hot ct matches 3.. run data modify storage ct:state args.mood set value "hot"',
    "function ct:mark with storage ct:state args",
    // setblock した直後に読む。
    `execute store success score #lit ct if block 8 ${walk} 16 minecraft:red_wool`,
    `execute if block 8 ${walk} 16 minecraft:red_wool run scoreboard players add #red ct 1`,
    "scoreboard players operation #feed ct_native = #hash ct",
    "scoreboard players operation #feed ct_native %= #17 ct",
    "data modify storage ct:bus args.key set from storage ct:state args.mood",
    "execute store result storage ct:bus args.amount int 1 run scoreboard players get #alive ct",
    "schedule function ct:later/echo 1t",
    "schedule function ct:later/check 2t append",
    ...record("tail", ["hash", "#hash"], ["slot", "#slot"], ["red", "#red"], ["feed", "#feed", "ct_native"]),
  ],
  "ct:mark": [
    `$setblock $(x) ${walk} 12 minecraft:gold_block`,
    `$execute if score #hot ct matches 3.. run setblock $(x) ${walk} 12 minecraft:red_wool`,
    `$execute if block $(x) ${walk} 12 minecraft:red_wool run setblock 8 ${walk} 16 minecraft:red_wool`,
    `$execute unless block $(x) ${walk} 12 minecraft:red_wool run setblock 8 ${walk} 16 minecraft:blue_wool`,
    "$scoreboard players add #slot$(slot) ct $(x)",
    "$data modify storage ct:state marks append value {x:$(x),slot:$(slot),mood:\"$(mood)\"}",
  ],

  // ---- 予約した関数 ----
  "ct:later/echo": [
    ...mix("#alive"),
    ...record("echo", ["hash", "#hash"], ["beat", "#beat"]),
  ],
  "ct:later/check": [
    "scoreboard players add #checks ct 1",
    ...mix("#checks"),
    ...record("check", ["hash", "#hash"], ["checks", "#checks"]),
    `execute ${near},limit=1] run scoreboard players add @s ct_hp 1`,
  ],

  // ---- コマンドブロックから呼ぶ関数 ----
  "ct:block/pick": [
    `execute ${near},limit=1] run tag @s add ct_pick`,
    ...record("pick", ["hash", "#hash"], ["alive", "#alive"]),
    "execute store result score #picked ct run scoreboard players get @e[type=minecraft:armor_stand,tag=ct_pick,limit=1] ct_hp",
    ...mix("#picked"),
    "return run scoreboard players get #alive ct",
  ],
  "ct:block/tally": [
    "scoreboard players operation #kills ct += #shot ct",
    ...mix("#shot"),
    ...record("tally", ["hash", "#hash"], ["shot", "#shot"], ["kills", "#kills"]),
  ],
  "ct:block/bus": [
    "$data modify storage ct:bus seen append value {key:\"$(key)\",amount:$(amount)}",
    "$scoreboard players add #sum ct_bus $(amount)",
    "scoreboard players operation #sum ct_bus *= #3 ct_bus",
    "scoreboard players operation #sum ct_bus %= #m ct_bus",
    "execute store result storage ct:bus total int 1 run scoreboard players get #sum ct_bus",
    // 先に動いたチェーン（ct:block/tally）の後の #hash に混ぜる。
    ...mix("#sum", "ct_bus"),
    ...record("bus", ["hash", "#hash"]),
  ],
  "ct:block/tap": [
    "scoreboard players operation #sum ct_tap += #beat ct",
    "scoreboard players operation #sum ct_tap *= #3 ct_tap",
    "scoreboard players operation #sum ct_tap %= #m ct_tap",
    "return run scoreboard players get #sum ct_tap",
  ],
};

const chain = (z: number, commands: [command: string, conditional?: boolean][]): ScenarioCommandBlock[] =>
  commands.map(([command, conditional = false], i) => ({
    pos: [20 + i, walk, z], kind: i ? "chain" : "repeat", facing: "east", alwaysActive: true, conditional, command,
  }));

/** チェーンの先頭の座標と、変換で選ばれるはずの実行方式。 */
export const chainRoutes = {
  [`20,${walk},24`]: { status: "runtime", deferred: true },
  [`20,${walk},26`]: { status: "runtime", deferred: true },
  [`20,${walk},28`]: { status: "runtime", deferred: false },
  [`20,${walk},30`]: { status: "native", deferred: false },
};

const commandBlocks: ScenarioCommandBlock[] = [
  { pos: [4, walk, 4], kind: "impulse", facing: "north", alwaysActive: false, command: "scoreboard players set #go ct 1" },
  // 委譲した tag・kill の結果を後ろのブロックが読む（tick のコマンドブロックの後に回る）。
  ...chain(24, [
    [`execute ${run} run function ct:block/pick`],
    ["scoreboard players remove @e[type=minecraft:armor_stand,tag=ct_pick] ct_hp 3", true],
    ["scoreboard players set #shot ct 0"],
    ["execute store success score #shot ct run kill @e[type=minecraft:armor_stand,tag=ct_pick,scores={ct_hp=..0}]"],
    [`setblock 6 ${walk} 14 minecraft:redstone_block`, true],
    ["tag @e[type=minecraft:armor_stand,tag=ct_pick] remove ct_pick"],
    [`execute ${run} run function ct:block/tally`],
  ]),
  // マクロを実行時に展開するため、これも後に回る。上のチェーンと #hash を取り合う。
  ...chain(26, [
    [`execute ${run} run function ct:block/bus with storage ct:bus args`],
    [`execute ${run} run data modify storage ct:bus log append value {}`],
    ["execute store result storage ct:bus log[-1].sum int 1 run scoreboard players get #sum ct_bus", true],
  ]),
  // 委譲する命令がなく、起動口の中で終わる。
  ...chain(28, [
    [`execute ${run} store result storage ct:tap last int 1 run function ct:block/tap`],
    ["data modify storage ct:tap log append value {}", true],
    ["execute store result storage ct:tap log[-1].sum int 1 run scoreboard players get #sum ct_tap", true],
  ]),
  // BE のコマンドのまま動く。
  ...chain(30, [
    [`execute ${run} run scoreboard players operation #n ct_native += #feed ct_native`],
    ["scoreboard players operation #n ct_native *= #3 ct_native", true],
    ["scoreboard players operation #n ct_native %= #m ct_native", true],
    ["scoreboard players add #count ct_native 1", true],
  ]),
];

const constants: [holder: string, objective: string, value: number][] = [
  ...[-1, 5, 17, 31].map((n): [string, string, number] => [`#${n}`, "ct", n]), ["#sign", "ct", 1], ["#mod", "ct", 1_000_003],
  ...["ct_native", "ct_bus", "ct_tap"].flatMap((id): [string, string, number][] => [["#3", id, 3], ["#m", id, 9973]]),
  ...["#go", "#run", "#beat", "#phase", "#next", "#hash", "#in", "#hot", "#kills", "#shot", "#damage", "#index", "#roll", "#red", "#checks", "#picked", "#tap", "#weak"]
    .map((holder): [string, string, number] => [holder, "ct", 0]),
  ["#n", "ct_native", 1], ["#feed", "ct_native", 0], ["#count", "ct_native", 0], ["#sum", "ct_bus", 1], ["#sum", "ct_tap", 1],
];

/** データパックの行数とコマンドブロックの数。 */
export const coupledTickSize = { lines: Object.values(functions).flat().length, blocks: commandBlocks.length };

/** `units` は最初に置くユニットの数。照合は12体で行い、13体以上は間隔を詰めて置く（measure.ts の計測用）。 */
export function coupledTickMap(units = 12): RepresentativeMap {
  if (!Number.isSafeInteger(units) || units < 1 || units > 256) throw new Error("units must be 1..256");
  // 増援（x=30.5 から）の手前に収める。座標は2進の小数で割り切れる値にする。
  const gap = units <= 12 ? 1 : Math.floor(16 * 16 / units) / 16;
  const x = (i: number) => 14 + i * gap + (units <= 12 ? 0.5 : 0);
  const observe: Checkpoint["observe"] = {
    scores: ["ct", "ct_native", "ct_bus", "ct_tap"],
    storage: ["ct:state", "ct:bus", "ct:tap"],
    blocks: [
      { from: [4, walk, 14], to: [6, walk, 14] },
      { from: [8, walk, 12], to: [22, walk, 12] },
      { from: [8, walk, 16] },
    ],
    entityTags: ["ct_unit"], entityDetails: true, entityScores: ["ct_hp", "ct_act", "ct_low"],
  };
  const required = ["scores.ct", "scores.ct_native", "scores.ct_bus", "scores.ct_tap", "storage.ct:state", "storage.ct:bus", "storage.ct:tap", "blocks", "entities", "entityDetails"];
  const section: Section = {
    id: "coupled-tick",
    bounds: { from: [2, floor, 2], to: [50, walk + 3, 40] },
    setup: [
      `fill 2 ${floor} 2 50 ${floor} 40 minecraft:smooth_stone`,
      `fill 12 ${floor} 11 44 ${floor} 11 minecraft:gold_block`,
      `fill 12 ${floor} 13 44 ${floor} 14 minecraft:gold_block`,
      ...Array.from({ length: units }, (_, i) => `summon minecraft:armor_stand ${x(i).toFixed(4)} ${walk} 10.5 {Tags:["ct_unit"]}`),
      ...Array.from({ length: units }, (_, i) =>
        `scoreboard players set @e[type=minecraft:armor_stand,tag=ct_unit,x=${x(i)},y=${walk},z=10.5,distance=..${gap * 0.4}] ct_hp ${6 + (i * 5) % 9}`),
      "scoreboard players set @e[type=minecraft:armor_stand,tag=ct_unit] ct_act 0",
    ],
    datapack: { functions, functionTags: { "minecraft:tick": { values: ["ct:tick/main", "ct:tick/scan", "ct:tick/tail"] } } },
    commandBlocks,
    buttons: [button],
    start: { id: "before", observe, required },
    steps: [{ button, ticks: 25 }],
    finish: { id: "after", observe, required },
  };
  return {
    spawn: [6, walk, 8],
    setup: [
      ...["ct", "ct_native", "ct_bus", "ct_tap", "ct_hp", "ct_act", "ct_low"].map((id) => `scoreboard objectives add ${id} dummy`),
      ...constants.map(([holder, objective, value]) => `scoreboard players set ${holder} ${objective} ${value}`),
      `scoreboard players set #alive ct ${units}`,
      "data modify storage ct:state trace set value []",
      "data modify storage ct:state dead set value []",
      "data modify storage ct:state marks set value []",
      "data modify storage ct:bus seen set value []",
      "data modify storage ct:bus log set value []",
      'data modify storage ct:bus args set value {key:"none",amount:0}',
      "data modify storage ct:bus total set value 0",
      "data modify storage ct:tap log set value []",
      "data modify storage ct:tap last set value 0",
    ],
    sections: [section],
  };
}
