import { waitBedrockTicks } from "../poc-kit.ts";
import { javaTicks } from "../scenario/run.ts";
import type { ScenarioDatapack, Vec3 } from "../scenario/types.ts";
import { simulatedInput } from "../simulated-player.ts";
import { representativeMap as previousMap } from "./click-ui.ts";
import { prepareRoomPlayer } from "./room-player.ts";
import { dataPlayer, dataSection, dataSetup } from "./data-room.ts";
import type { Checkpoint, RepresentativeMap, Section } from "./run.ts";

const player = "ReprReward";
const fn = "representative:reward_room";
const objective = "repr_reward";
const station = "@a[x=30,y=-57,z=15,dx=20,dy=3,dz=2]";
const chest = "35 -57 15";
const target = "repr_reward_target";
const exit: Vec3 = [50, -57, 16];
const gold: Vec3 = [51, -58, 16];
const set = (holder: string, value: number) => `scoreboard players set ${holder} ${objective} ${value}`;
const area = (min: number, max: number) => ({
  type: "minecraft:entity_properties", entity: "this", predicate: { "minecraft:location": {
    position: { x: { min, max }, y: { min: -57, max: -55 }, z: { min: 15, max: 18 } },
  } },
});
const criteria = {
  inventory: { trigger: "minecraft:inventory_changed", conditions: { player: area(30, 50), items: [{ items: "minecraft:lapis_lazuli" }] } },
  ate: { trigger: "minecraft:consume_item", conditions: { player: area(30, 50), item: { items: "minecraft:golden_apple" } } },
  arrived: { trigger: "minecraft:location", conditions: { player: area(39, 41) } },
  defeated: { trigger: "minecraft:player_killed_entity", conditions: { player: area(30, 50),
    entity: { type: "minecraft:entity_properties", entity: "this", predicate: {
      "minecraft:entity_type": "minecraft:chicken", "minecraft:nbt": `{Tags:["${target}"]}`,
    } },
  } },
};
const advancements = Object.fromEntries(Object.entries(criteria).map(([name, criterion]) => [
  `${fn}/${name}`, { criteria: { test: criterion }, rewards: { function: `${fn}/${name}` } },
]));
const lootPool = (name: string, count = 1) => ({
  rolls: 1, entries: [{ type: "minecraft:item", name: `minecraft:${name}`,
    ...(count === 1 ? {} : { modifier: { type: "minecraft:set_count", count } }),
  }],
});
const flags = Object.keys(criteria);
const holders = [...flags, "supplied", "stored", "rule"];
const buttonSpecs = [
  { x: 32, label: "Claim supplies", action: `if score supplied ${objective} matches 0 as ${station} at @s run function ${fn}/supply` },
  { x: 46, label: "Enable keep inventory", action: "run gamerule minecraft:keep_inventory true" },
  { x: 48, label: "Test exit", action: `run function ${fn}/test_exit` },
];
const buttons = buttonSpecs.map(({ x, label }) => ({ pos: [x, -57, 16] as Vec3, facing: "up" as const, label }));
const press = (i: number) => ({ button: buttons[i]!, ticks: 6 });

const checkpoint = (id: string): Checkpoint => ({
  id,
  observe: { scores: ["repr_stage", objective], blocks: [exit, gold].map(from => ({ from })), players: [player] },
  required: ["scores.repr_stage.stage", `scores.${objective}`, `blocks.${exit.join(",")}`, `blocks.${gold.join(",")}`, `players.${player}.inventory`],
});
const read = (id: string) => ({ checkpoint: checkpoint(id) });
const move = (pos: Vec3): Section["steps"][number] => ({ input: {
  java: async java => { await java.moveFakePlayer(player, pos); await javaTicks(java, 25); },
  bedrock: async bds => {
    const response = await bds.exec(`tp ${player} ${pos.join(" ")}`);
    if (!response.ok) throw new Error(JSON.stringify(response));
    await waitBedrockTicks(bds, 25);
  },
} });
const eat: Section["steps"][number] = { input: {
  java: async java => {
    await java.exec(`player ${player} use continuous`);
    await javaTicks(java, 40);
    await java.exec(`player ${player} stop`);
    await javaTicks(java, 4);
  },
  bedrock: async bds => {
    await simulatedInput(bds, { op: "use", name: player });
    await waitBedrockTicks(bds, 40);
    await simulatedInput(bds, { op: "stop", name: player });
    await waitBedrockTicks(bds, 4);
  },
} };
const attack: Section["steps"][number] = { input: {
  java: async java => {
    await java.exec(`player ${player} look at 45.5 -56.7 16.5`);
    await java.exec(`player ${player} attack once`);
    await javaTicks(java, 12);
  },
  bedrock: async bds => {
    if (await simulatedInput(bds, { op: "attack", name: player, tag: target }) !== true) {
      throw new Error("Attack on the training chicken failed");
    }
    await waitBedrockTicks(bds, 12);
  },
} };

const datapack: ScenarioDatapack = {
  advancements,
  lootTables: {
    [`${fn}/kit`]: { pools: [lootPool("golden_apple"), lootPool("lapis_lazuli")] },
    [`${fn}/reserve`]: { pools: [lootPool("iron_ingot", 2)] },
  },
  functions: {
    ...Object.fromEntries(flags.map(flag => [`${fn}/${flag}`, [`scoreboard players add ${flag} ${objective} 1`]])),
    [`${fn}/supply`]: [
      `loot give @s loot ${fn}/kit`,
      `loot insert ${chest} loot ${fn}/reserve`,
      `execute store result score stored ${objective} run data get block ${chest} Items[{id:"minecraft:iron_ingot"}].count`,
      "gamerule minecraft:mob_drops false",
      `summon minecraft:chicken 45.5 -57 16.5 {Tags:["${target}"],NoAI:1b,Health:1f,PersistenceRequired:1b}`,
      set("supplied", 1),
    ],
    [`${fn}/test_exit`]: [
      `execute store result score rule ${objective} run gamerule minecraft:keep_inventory`,
      `execute if score rule ${objective} matches 1 if score stored ${objective} matches 2 ${flags.map(flag => `if score ${flag} ${objective} matches 1`).join(" ")} run function ${fn}/finish`,
    ],
    [`${fn}/finish`]: [
      "fill 50 -57 16 50 -56 16 minecraft:air",
      `setblock ${gold.join(" ")} minecraft:gold_block`,
      "gamerule minecraft:mob_drops true",
      "scoreboard players set stage repr_stage 9",
    ],
  },
};

export const rewardSection: Section = {
  id: "reward-room",
  bounds: { from: [30, -59, 15], to: [52, -55, 17] },
  setup: [
    "fill 30 -58 15 52 -58 17 minecraft:smooth_stone",
    "fill 42 -57 15 50 -56 15 minecraft:polished_andesite",
    "fill 42 -57 17 50 -56 17 minecraft:polished_andesite",
    "fill 39 -58 15 40 -58 17 minecraft:lime_wool",
    "fill 50 -57 16 50 -56 16 minecraft:iron_block",
    `setblock ${chest} minecraft:chest`,
    'setblock 32 -57 15 minecraft:oak_sign[rotation=0]{front_text:{messages:["Claim supplies","Keep the lapis","Eat golden apple","Walk over lime"]}}',
    'setblock 44 -55 15 minecraft:oak_sign[rotation=0]{front_text:{messages:["Defeat chicken","46: enable rule","48: test exit",""]}}',
  ],
  commandBlocks: buttonSpecs.map(({ x, action }) => ({
    pos: [x, -58, 16], kind: "impulse", facing: "up", alwaysActive: false,
    command: `execute if score stage repr_stage matches 8 ${action}`,
  })),
  buttons,
  datapack,
  prepare: prepareRoomPlayer(player, [31, -57, 16]),
  start: checkpoint("initial"),
  steps: [
    press(0), read("supplied"), press(0), read("repeat-supply"),
    eat, read("ate"), move([39.5, -57, 16.5]), read("arrived"),
    move([44, -57, 16.5]), attack, read("defeated"),
    press(2), read("rule-disabled"), press(1), press(2),
  ],
  finish: checkpoint("exit"),
};

const setup = ["gamerule minecraft:keep_inventory false", `scoreboard objectives add ${objective} dummy`, ...holders.map(h => set(h, h === "rule" ? -1 : 0))];
export const rewardMap: RepresentativeMap = {
  carpet: true, players: [player], spawn: [31, -57, 16],
  setup: ["scoreboard objectives add repr_stage dummy", "scoreboard players set stage repr_stage 8", ...setup],
  sections: [rewardSection],
};

export const representativeMap: RepresentativeMap = {
  ...previousMap,
  players: [...previousMap.players ?? [], dataPlayer, player],
  setup: [...previousMap.setup, ...dataSetup, ...setup],
  sections: previousMap.sections.map(section => section.id === "click-ui" ? {
    ...section,
    setup: [...section.setup, "fill 15 -57 18 15 -56 18 minecraft:air"],
  } : section).concat(dataSection, rewardSection),
};
