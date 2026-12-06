import type { PlaytestButton } from "../playtest.ts";
import type { ScenarioCommandBlock, Vec3 } from "../scenario/types.ts";
import { blocksAndProgressMap } from "./progress.ts";
import type { Checkpoint, RepresentativeMap, Section } from "./run.ts";

const floor = -58;
const walk = floor + 1;
const fn = "representative:circuits";
const signal = "repr_signal";
const at = (pos: Vec3) => pos.join(" ");
const leverState = (on: boolean) => `minecraft:lever[face=floor,facing=north,powered=${on}]`;

const bays = [
  // 錆びない銅を使う。素の銅はランダム tick で錆び、BDS で判定が外れた (#522)。
  { name: "Copper", probe: "waxed_copper_block", correct: 0 },
  { name: "Quartz", probe: "quartz_block", correct: 1 },
  { name: "Slate", probe: "deepslate", correct: 1 },
  { name: "Brass", probe: "gold_block", correct: 0 },
  { name: "Ceramic", probe: "terracotta", correct: 1 },
  { name: "Archive", probe: "purpur_block", correct: 0 },
] as const;

function bay(index: number) {
  const { name, probe, correct } = bays[index]!;
  const x = 46 - index * 8;
  const p = (dx: number, z: number, y = walk): Vec3 => [x + dx, y, z];
  const id = `bay-${index + 1}`;
  const path = `${fn}/bay_${index + 1}`;
  const objective = `repr_circuit_${index + 1}`;
  const tag = `repr_target_${index + 1}`;
  const selector = `@e[type=minecraft:armor_stand,tag=${tag}]`;
  const lever = p(6, 59);
  const gate = p(0, 60);
  const top = p(0, 60, walk + 1);
  const ready = p(2, 57, walk + 1);
  const target = p(1, 56);
  const untagged = `@e[type=minecraft:armor_stand,x=${target[0]},y=${target[1]},z=${target[2]},distance=..1,tag=!${tag}]`;
  const lampOffsets = [2, 4];
  const lamps = lampOffsets.map((dx) => p(dx, 63));
  const handles = lampOffsets.map((_, i) => `bay${index + 1}_${i + 1}`);
  const active = "if score stage repr_stage matches 2";
  const idle = `${active} if score pulses ${objective} matches 0`;
  const loading = `${idle} if score cleared ${objective} matches 0`;
  const score = "scoreboard players";
  const buttons: PlaytestButton[] = [
    { label: "Arm target", pos: p(2, 59), facing: "south" },
    { label: "Clear target", pos: p(4, 59), facing: "south" },
    ...lampOffsets.map((dx, i): PlaytestButton => ({ label: `Test ${i + 1}`, pos: p(dx, 60), facing: "north" })),
  ];
  const sign = (pos: Vec3, block: string, lines: string[]) =>
    `setblock ${at(pos)} minecraft:${block}{front_text:{messages:${JSON.stringify(lines)}},is_waxed:1b}`;
  const setup = [
    `fill ${at(p(0, 54, floor))} ${at(p(7, 63, floor))} minecraft:smooth_stone`,
    `fill ${at(p(0, 54))} ${at(p(7, 54, walk + 1))} minecraft:polished_andesite`,
    `fill ${at(p(0, 63))} ${at(p(7, 63, walk + 1))} minecraft:polished_andesite`,
    `fill ${at(p(0, 55))} ${at(p(0, 62, walk + 1))} minecraft:polished_andesite`,
    `fill ${at(gate)} ${at(top)} minecraft:iron_block`,
    `setblock ${at(lever)} ${leverState(false)}`,
    `setblock ${at(ready)} minecraft:light_gray_wool`,
    sign(p(7, 58), "oak_sign[rotation=0]", [`${name} circuit`, "Arm, then clear.", "Lift the lever,", "then lower it."]),
    sign(p(7, 62), "oak_sign[rotation=8]", ["Test both inputs.", "One lamp must be", "lit to open", "the gate."]),
    ...buttons.flatMap(({ pos: [bx, by, bz], facing, label }) => [
      `setblock ${bx} ${by + 1} ${bz + (facing === "north" ? 1 : -1)} minecraft:smooth_stone`,
      sign([bx, by + 1, bz], `oak_wall_sign[facing=${facing}]`, [label, "", "", ""]),
    ]),
    `summon minecraft:armor_stand ${at(target)}`,
    ...lampOffsets.flatMap((dx, i) => [
      `setblock ${at(p(dx, 61, floor))} minecraft:${i === correct ? probe : "stone"}`,
      // The comparator's input is the command block to its north. Its output
      // powers the lamp through the block on its south side.
      `setblock ${at(p(dx, 62))} minecraft:comparator[facing=north]`,
      `setblock ${at(p(dx, 63))} minecraft:redstone_lamp`,
    ]),
  ];
  const cb = (dx: number, z: number, kind: ScenarioCommandBlock["kind"], command: string,
    settings: Partial<Pick<ScenarioCommandBlock, "facing" | "alwaysActive" | "conditional">> = {}): ScenarioCommandBlock => ({
    pos: p(dx, z), kind, facing: "north", alwaysActive: kind !== "impulse", command, ...settings,
  });
  const commandBlocks: ScenarioCommandBlock[] = [
    cb(2, 58, "impulse", `execute ${loading} if entity ${untagged} run function ${path}/arm`),
    cb(2, 57, "chain", `execute ${loading} run tag ${untagged} add ${tag}`),
    cb(2, 56, "chain", `function ${path}/ready`, { conditional: true }),
    cb(2, 55, "chain", `execute if entity ${selector}`),
    cb(4, 58, "impulse", `execute ${idle} run kill ${selector}`),
    cb(4, 57, "chain", `function ${path}/cleared`, { conditional: true }),
    cb(4, 56, "chain", `execute ${idle} run ${score} set attempted ${objective} 1`),
    cb(4, 55, "chain", `execute unless entity ${selector}`),
    cb(6, 58, "repeat", `execute if score cleared ${objective} matches 1 run ${score} add pulses ${objective} 1`, { alwaysActive: false }),
    cb(6, 55, "repeat", `execute ${active} if score pulses ${objective} matches 1.. if block ${at(lever)} minecraft:lever[powered=false] if block ${at(lamps[correct]!)} minecraft:redstone_lamp[lit=true] unless block ${at(gate)} minecraft:air run function ${path}/open`),
    ...lampOffsets.map((dx, i) => cb(dx, 61, "impulse",
      `execute if block ~ ~-1 ~ minecraft:${probe} run ${score} add ${handles[i]} ${signal} 1`, { facing: "up" })),
  ];
  const functions = {
    [`${path}/arm`]: [`${score} set attempted ${objective} 0`],
    [`${path}/ready`]: [`setblock ${at(ready)} minecraft:yellow_wool`],
    [`${path}/cleared`]: [`${score} set cleared ${objective} 1`],
    [`${path}/open`]: [`fill ${at(gate)} ${at(top)} minecraft:air`],
  };
  // BDS は観測やコマンドの間も tick が進むため、動力のある間のカウンタは Java（tick を止めて記録）より多くなる (#693)。
  // 停止後に増えないことは両版でテストが確かめる。
  const counted = ["powered", "stopped", "signal-right", "repeated"];
  const checkpoint = (step: string): Checkpoint => {
    const blocks = [gate, top, ready, ...lamps];
    return {
      ...counted.includes(step) ? { known: { [`scores.${objective}.pulses`]: "BDS は観測中も tick が進み、動力のある間の回数が増える (#693)" } } : {},
      id: `${id}-${step}`,
      observe: { scores: ["repr_stage", objective, signal], blocks: blocks.map((from) => ({ from })), entityTags: [tag] },
      required: [
        "scores.repr_stage.stage",
        ...["cleared", "attempted"].map((field) => `scores.${objective}.${field}`),
        ...handles.map((holder) => `scores.${signal}.${holder}`),
        ...blocks.map((pos) => `blocks.${pos.join(",")}`),
        "entities",
      ],
    };
  };
  const toggle = (on: boolean): Section["steps"][number] => ({
    input: {
      java: async (server) => {
        const result = await server.exec(`setblock ${at(lever)} ${leverState(on)}`);
        if (!result.includes("Changed the block")) throw new Error(`Java lever ${at(lever)}: ${result}`);
      },
      bedrock: async (server) => {
        const result = await server.exec(`setblock ${at(lever)} lever ["lever_direction"="up_north_south","open_bit"=${on}]`);
        if (!result.ok) throw new Error(`BE lever ${at(lever)}: ${result.error}`);
      },
    },
  });
  // BDS では押下から比較器の先のランプが点くまで 2〜10 tick かかった。5 tick では観測が点灯より先になることがある (#522)。
  const signalTicks = 20;
  const steps: Section["steps"] = [
    { checkpoint: checkpoint("initial") },
    { button: buttons[3 - correct]!, ticks: signalTicks },
    { checkpoint: checkpoint("signal-wrong") },
    { button: buttons[1]!, ticks: 5 },
    { checkpoint: checkpoint("empty") },
    { button: buttons[0]!, ticks: 5 },
    { checkpoint: checkpoint("loaded") },
    { button: buttons[1]!, ticks: 5 },
    { checkpoint: checkpoint("cleared") },
    toggle(true),
    { ticks: 8 },
    { checkpoint: checkpoint("powered") },
    toggle(false),
    { ticks: 8 },
    { checkpoint: checkpoint("stopped") },
    { button: buttons[2 + correct]!, ticks: signalTicks },
    { checkpoint: checkpoint("signal-right") },
    { button: buttons[1]!, ticks: 8 },
    { checkpoint: checkpoint("repeated") },
  ];
  return { id, objective, tag, handles, correct, gate, top, ready, lamps, setup, commandBlocks, buttons, functions, steps };
}

export const circuitBays = bays.map((_, index) => bay(index));
const first = circuitBays[0]!;
const last = circuitBays.at(-1)!;
const completion: Vec3 = [7, floor, 60];
const exit: Vec3 = [5, walk, 60];
const finalizer: ScenarioCommandBlock = {
  pos: [7, walk, 55], kind: "repeat", facing: "up", alwaysActive: true,
  command: `execute if score stage repr_stage matches 2 if block ${at(last.gate)} minecraft:air run function ${fn}/finish`,
};

export const circuitSection: Section = {
  id: "circuits",
  bounds: { from: [5, floor, 54], to: [53, walk + 1, 63] },
  setup: [
    ...circuitBays.flatMap(({ setup }) => setup),
    `fill 54 ${floor} 60 57 ${floor} 60 minecraft:smooth_stone`,
    `setblock 5 ${floor} 60 minecraft:smooth_stone`,
    `setblock ${at(exit)} minecraft:iron_block`,
  ],
  datapack: {
    functions: {
      ...Object.assign({}, ...circuitBays.map(({ functions }) => functions)),
      [`${fn}/finish`]: [
        `setblock ${at(completion)} minecraft:gold_block`,
        `setblock ${at(exit)} minecraft:air`,
        `fill 2 ${walk} 53 2 ${walk + 1} 53 minecraft:air`,
        "scoreboard players set stage repr_stage 3",
      ],
    },
  },
  commandBlocks: [...circuitBays.flatMap(({ commandBlocks }) => commandBlocks), finalizer],
  buttons: circuitBays.flatMap(({ buttons }) => buttons),
  start: { id: "entrance", observe: { scores: ["repr_stage"] }, required: ["scores.repr_stage.stage"] },
  steps: circuitBays.flatMap(({ steps }) => steps),
  finish: {
    id: "exit",
    observe: { scores: ["repr_stage"], blocks: [completion, exit].map((from) => ({ from })) },
    required: ["scores.repr_stage.stage", ...[completion, exit].map((pos) => `blocks.${pos.join(",")}`)],
  },
};

const setup = [
  `scoreboard objectives add ${signal} dummy`,
  ...circuitBays.flatMap(({ objective, handles }) => [
    `scoreboard objectives add ${objective} dummy`,
    ...["attempted", "cleared", "pulses"].map((field) => `scoreboard players set ${field} ${objective} 0`),
    ...handles.map((holder) => `scoreboard players set ${holder} ${signal} 0`),
  ]),
];

export const circuitMap: RepresentativeMap = {
  spawn: [first.gate[0] + 7, walk, 60],
  setup: ["scoreboard objectives add repr_stage dummy", "scoreboard players set stage repr_stage 2", ...setup],
  sections: [circuitSection],
};

export const blocksProgressAndCircuitsMap: RepresentativeMap = {
  ...blocksAndProgressMap,
  setup: [...blocksAndProgressMap.setup, ...setup],
  sections: [...blocksAndProgressMap.sections, circuitSection],
};
