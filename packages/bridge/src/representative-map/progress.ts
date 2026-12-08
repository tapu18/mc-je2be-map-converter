import type { PlaytestButton } from "../playtest.ts";
import { javaTicks } from "../scenario/run.ts";
import type { ScenarioCommandBlock, Vec3 } from "../scenario/types.ts";
import { waitBedrockTicks } from "../poc-kit.ts";
import { blockMap, blockSection } from "./blocks.ts";
import type { Checkpoint, RepresentativeMap, Section } from "./run.ts";

const fn = "representative:progress";
const sequence = "repr_progress";
const floor = -58;
const walk = floor + 1;
const closed = "minecraft:iron_block";
const indicator = "minecraft:gold_block";
const at = (pos: Vec3) => pos.join(" ");

const rooms = [
  { name: "Copper relay", wrong: [1, 2], delay: 60, mode: "replace" },
  { name: "Slate relay", wrong: [4], delay: 48, mode: "append" },
  { name: "Quartz relay", wrong: [2], delay: 56, mode: "replace" },
  { name: "Archive relay", wrong: [2, 4], delay: 64, mode: "append" },
] as const;

function relay(index: number) {
  const { name, wrong, delay, mode } = rooms[index]!;
  const z = 16 + 11 * index;
  const path = `${fn}/relay_${index + 1}`;
  const objective = `repr_relay_${index + 1}`;
  const storage = `representative:relay_${index + 1}`;
  const marker: Vec3 = [61, walk, z + 7];
  const gate: Vec3 = [58, walk, z + 10];
  const top: Vec3 = [58, walk + 1, z + 10];
  const rail: Vec3 = [55, walk, z + 7];
  const score = "scoreboard players";
  const fields = ["input", "queued", "checks", "readback", "result", "acquired", "retained", "armed", "cancelled", "elapsed", "opened"];
  const available = `if score stage repr_stage matches 1 if score relay ${sequence} matches ${index}`;
  const lamp = (block: string) => `setblock ${at(rail)} minecraft:${block}`;

  const functions = {
    [`${path}/load`]: [
      ...fields.map((field) => `${score} add ${field} ${objective} 0`),
      `execute unless data storage ${storage} marker run data modify storage ${storage} marker set value {x:${marker[0]},y:${marker[1]},z:${marker[2]}}`,
      `execute unless data storage ${storage} accepted run data modify storage ${storage} accepted set value 0`,
      `execute store result score retained ${objective} run data get storage ${storage} accepted`,
    ],
    [`${path}/wrong`]: [
      lamp("red_wool"),
      "return 0",
    ],
    [`${path}/validate`]: [
      `execute store result storage ${storage} candidate int 1 run ${score} get input ${objective}`,
      `execute store result score readback ${objective} run data get storage ${storage} candidate`,
      `execute unless score readback ${objective} matches 3 run return run function ${path}/wrong`,
      `execute if score acquired ${objective} matches 0 run function ${path}/acquire`,
      "return 3",
    ],
    [`${path}/acquire`]: [
      `execute store result storage ${storage} accepted int 1 run ${score} get readback ${objective}`,
      `${score} set acquired ${objective} 1`,
    ],
    [`${path}/marker`]: [
      '$setblock $(x) $(y) $(z) ' + indicator,
    ],
    [`${path}/tick`]: [
      `${score} set queued ${objective} 0`,
      `${score} add checks ${objective} 1`,
      `execute store result score result ${objective} run function ${path}/validate`,
      `execute if score result ${objective} matches 3 run function ${path}/arm`,
    ],
    [`${path}/arm`]: [
      `execute unless block ${at(marker)} ${indicator} run function ${path}/marker with storage ${storage} marker`,
      `${score} set armed ${objective} 1`,
      lamp("yellow_wool"),
      `schedule function ${path}/expire ${delay}t ${mode}`,
    ],
    [`${path}/cancel`]: [
      `execute store result score cancelled ${objective} run schedule clear ${path}/expire`,
      `${score} set armed ${objective} 0`,
      lamp("blue_wool"),
    ],
    [`${path}/expire`]: [
      `${score} add elapsed ${objective} 1`,
      `execute unless score armed ${objective} matches 1 run return 0`,
      `${score} set armed ${objective} 0`,
      `execute unless block ${at(marker)} ${indicator} run return 0`,
      `execute ${available} run return run function ${path}/open`,
    ],
    [`${path}/open`]: [
      `fill ${at(gate)} ${at(top)} minecraft:air`,
      lamp("lime_wool"),
      `${score} add opened ${objective} 1`,
      `${score} add relay ${sequence} 1`,
      ...(index === rooms.length - 1 ? [`function ${fn}/finish`] : []),
      "return 1",
    ],
  };
  const choices = [...wrong, 3, "cancel"] as const;
  const buttons: PlaytestButton[] = choices.map((choice, i) => ({
    label: choice === "cancel" ? "Cancel" : `Send ${choice}`,
    pos: [55 + 2 * i, walk, z + 3],
    facing: "north",
  }));
  const commandBlocks: ScenarioCommandBlock[] = buttons.map((button, i) => {
    const choice = choices[i]!;
    const submit = `${path}/send_${choice}`;
    if (choice !== "cancel") {
      Object.assign(functions, { [submit]: [
        `${score} set input ${objective} ${choice}`,
        `${score} set queued ${objective} 1`,
      ] });
    }
    return {
      pos: [button.pos[0], walk, z + 4],
      kind: "impulse",
      facing: "north",
      alwaysActive: false,
      command: choice === "cancel"
        ? `execute ${available} if score armed ${objective} matches 1 run function ${path}/cancel`
        : `execute ${available} if score armed ${objective} matches 0 run function ${submit}`,
    };
  });
  const sign = (pos: Vec3, block: string, lines: string[]) =>
    `setblock ${at(pos)} minecraft:${block}{front_text:{messages:${JSON.stringify(lines)}},is_waxed:1b}`;
  // A standing sign on top of a button has no support and breaks into an item when the button is placed (#793).
  // Hang each label on a block above the button's command block instead.
  const labels = buttons.map(({ pos: [x, y, buttonZ], label }) => ({ pos: [x, y + 1, buttonZ] as Vec3, label }));
  const setup = [
    `fill 54 ${floor} ${z} 62 ${floor} ${z + 10} minecraft:smooth_stone`,
    `fill 54 ${walk} ${z} 54 ${walk + 1} ${z + 10} minecraft:polished_andesite`,
    `fill 62 ${walk} ${z} 62 ${walk + 1} ${z + 10} minecraft:polished_andesite`,
    `fill 55 ${walk} ${z + 10} 57 ${walk + 1} ${z + 10} minecraft:polished_andesite`,
    `fill 59 ${walk} ${z + 10} 61 ${walk + 1} ${z + 10} minecraft:polished_andesite`,
    `fill ${at(gate)} ${at(top)} ${closed}`,
    lamp("light_gray_wool"),
    sign([58, walk, z + 1], "oak_sign[rotation=8]", [name, "Send the number", "of side walls", "plus the gate."]),
    ...labels.flatMap(({ pos: [x, y, labelZ], label }) => [
      `setblock ${x} ${y} ${labelZ + 1} minecraft:smooth_stone`,
      sign([x, y, labelZ], "oak_wall_sign[facing=north]", [label, "", "", ""]),
    ]),
  ];
  const checkpoint = (id: string): Checkpoint => ({
    id: `relay-${index + 1}-${id}`,
    observe: { scores: ["repr_stage", sequence, objective], storage: [storage], blocks: [marker, gate, top, rail].map((from) => ({ from })) },
    required: [
      "scores.repr_stage.stage", `scores.${sequence}.relay`,
      ...fields.map((field) => `scores.${objective}.${field}`),
      `storage.${storage}.accepted`,
      ...[marker, gate, top, rail].map((pos) => `blocks.${pos.join(",")}`),
    ],
  });
  const correct = buttons[wrong.length]!;
  const cancel = buttons.at(-1)!;
  const steps: Section["steps"] = [
    { checkpoint: checkpoint("initial") },
    ...wrong.flatMap((value, i) => [
      { button: buttons[i]!, ticks: 5 },
      { checkpoint: checkpoint(`wrong-${value}`) },
    ]),
    ...(index === 0 ? [
      { button: correct, ticks: 5 },
      { checkpoint: checkpoint("armed") },
      { button: cancel, ticks: 5 },
      { ticks: delay },
      { checkpoint: checkpoint("cancelled") },
      { restart: true } as const,
      { checkpoint: checkpoint("restored") },
    ] : []),
    { button: correct, ticks: 5 },
    { input: {
      // Java の時計は freeze される。BDS では複数の観測要求の間も進むので余裕を取る。
      java: (server) => javaTicks(server, delay - 5),
      bedrock: (server) => waitBedrockTicks(server, Math.floor(delay / 2) - 5),
    } },
    { checkpoint: checkpoint("before-expiry") },
    { ticks: delay },
    { checkpoint: checkpoint("opened") },
    { button: correct, ticks: 25 },
    { checkpoint: checkpoint("repeated") },
  ];
  return { path, objective, storage, marker, gate, top, rail, wrong, setup, functions, commandBlocks, buttons, labels, checkpoint, steps };
}

export const progressRelays = rooms.map((_, index) => relay(index));
const first = progressRelays[0]!;
const last = progressRelays.at(-1)!;
const setup = [
  `fill 56 ${floor} 8 58 ${floor} 8 minecraft:smooth_stone`,
  `fill 58 ${floor} 9 58 ${floor} 15 minecraft:smooth_stone`,
  `fill 57 ${floor} 60 59 ${floor} 62 minecraft:smooth_stone`,
  ...progressRelays.flatMap((room) => room.setup),
];

export const progressSection: Section = {
  id: "progress",
  bounds: { from: [54, floor, 16], to: [62, walk + 1, 62] },
  setup,
  datapack: {
    functions: {
      ...Object.assign({}, ...progressRelays.map((room) => room.functions)),
      [`${fn}/load`]: progressRelays.map(({ path }) => `function ${path}/load`),
      [`${fn}/tick`]: progressRelays.map(({ objective, path }) => `execute if score queued ${objective} matches 1 run function ${path}/tick`),
      [`${fn}/finish`]: ["scoreboard players add stage repr_stage 1"],
    },
    functionTags: {
      "minecraft:load": { values: [`${fn}/load`] },
      "minecraft:tick": { values: [`${fn}/tick`] },
    },
  },
  commandBlocks: progressRelays.flatMap((room) => room.commandBlocks),
  buttons: progressRelays.flatMap((room) => room.buttons),
  start: { id: "entrance", observe: { scores: ["repr_stage"] }, required: ["scores.repr_stage.stage"] },
  steps: [{ ticks: 1 }, ...progressRelays.flatMap((room) => room.steps), { restart: true }, { checkpoint: first.checkpoint("completed-save") }],
  finish: last.checkpoint("exit"),
};

const progressSetup = [
  `scoreboard objectives add ${sequence} dummy`,
  `scoreboard players set relay ${sequence} 0`,
  ...progressRelays.map(({ objective }) => `scoreboard objectives add ${objective} dummy`),
];

export const progressMap: RepresentativeMap = {
  spawn: [58, walk, 16],
  setup: ["scoreboard objectives add repr_stage dummy", "scoreboard players set stage repr_stage 1", ...progressSetup],
  sections: [progressSection],
};

export const blocksAndProgressMap: RepresentativeMap = {
  ...blockMap,
  setup: [...blockMap.setup, ...progressSetup],
  sections: [blockSection, progressSection],
};
