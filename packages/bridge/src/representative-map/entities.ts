import { javaAction } from "../scenario/run.ts";
import type { ScenarioCommandBlock, Vec3 } from "../scenario/types.ts";
import type { PlaytestButton } from "../playtest.ts";
import { blocksProgressAndCircuitsMap } from "./circuits.ts";
import type { Checkpoint, RepresentativeMap, Section } from "./run.ts";

const floor = -58;
const walk = floor + 1;
const objective = "repr_entity";
const namespace = "representative:entities";
const at = (pos: Vec3) => pos.join(" ");
const score = "scoreboard players";
const stage = "scores.repr_stage.stage";

const rooms = [
  { name: "Amethyst", gear: "iron_helmet", key: "amethyst_shard", count: 2, yaw: 90 },
  { name: "Copper", gear: "golden_helmet", key: "copper_ingot", count: 3, yaw: -90 },
  { name: "Quartz", gear: "diamond_helmet", key: "quartz", count: 4, yaw: 180 },
];

function makeRoom(config: typeof rooms[number], index: number) {
  const { name, gear, key, count, yaw } = config;
  const n = index + 1;
  const back = 53 - index * 12;
  const p = (x: number, dz: number, y = walk): Vec3 => [x, y, back - dz];
  const center = (x: number, dz: number, y = walk): Vec3 => [x + 0.5, y, back - dz + 0.5];
  const path = `${namespace}/room_${n}`;
  const phase = `room${n}`;
  const inspected = `gear${n}`;
  const uses = `keys${n}`;
  const tags = { actor: `repr_actor_${n}`, control: `repr_control_${n}`, marker: `repr_marker_${n}`, key: `repr_key_${n}` };
  const stand = `@e[type=minecraft:armor_stand,tag=${tags.actor},limit=1]`;
  const control = `@e[type=minecraft:armor_stand,tag=${tags.control},limit=1]`;
  const marker = `@e[type=minecraft:marker,tag=${tags.marker},limit=1]`;
  const moved = `repr_moved_${n}`;
  const origin = center(2, 4);
  const controlPos = center(8, 4);
  const via = center(3, 6, walk + 1);
  const target = center(7, 6, walk + 1);
  const destination = center(8, 8, walk + 1);
  const pad = center(5, 8);
  const itemPos = (x: number, dz: number) => center(x, dz, walk + 1);
  const gate = p(5, 11);
  const gateTop = p(5, 11, walk + 1);
  const lamp = p(4, 9, floor);
  const work = `if score stage repr_stage matches 3${index ? ` if score room${index} ${objective} matches 5` : ""}`;
  const when = (value: string, fn: string) => `execute ${work} if score ${phase} ${objective} matches ${value} run function ${path}/${fn}`;
  const matching = `{Item:{id:"minecraft:${key}",count:${count}}}`;
  const items = `type=minecraft:item,x=${pad[0]},y=${pad[1]},z=${pad[2]},distance=..1`;
  const accepted = `@e[${items},nbt=${matching},limit=1]`;
  const rejected = `@e[${items},nbt=!${matching}]`;
  const buttons = ["Prepare", "Route", "Inspect", "Clear", "Reset"].map((label, i): PlaytestButton => ({
    label, pos: p(1 + 2 * i, 2), facing: "up",
  }));
  const sign = (pos: Vec3, lines: string[]) =>
    `setblock ${at(pos)} minecraft:oak_sign[rotation=8]{front_text:{messages:${JSON.stringify(lines)}},is_waxed:1b}`;
  const setup = [
    `fill ${at(p(0, 11, floor))} ${at(p(10, 0, floor))} minecraft:smooth_stone`,
    `fill ${at(p(0, 11))} ${at(p(0, 0, walk + 1))} minecraft:polished_andesite`,
    `fill ${at(p(10, 11))} ${at(p(10, 0, walk + 1))} minecraft:polished_andesite`,
    `fill ${at(p(1, 11))} ${at(p(9, 11, walk + 1))} minecraft:polished_andesite`,
    `fill ${at(gate)} ${at(gateTop)} minecraft:iron_block`,
    `setblock ${at(p(5, 8, floor))} minecraft:chiseled_quartz_block`,
    `setblock ${at(lamp)} minecraft:light_gray_wool`,
    ...[origin, controlPos].map(([x, , z]) => `setblock ${Math.floor(x)} ${floor} ${Math.floor(z)} minecraft:polished_diorite`),
    `setblock ${at(p(2, 8))} minecraft:barrel{Items:[{Slot:0b,id:"minecraft:${key}",count:${count}},{Slot:1b,id:"minecraft:${key}",count:1},{Slot:2b,id:"minecraft:flint",count:${count}}]}`,
    sign(p(2, 9), [`${name} relay`, "Take the key.", `Drop ${count} together`, "on white quartz."]),
    ...buttons.map(({ pos: [x], label }) => sign(p(x, 1), [label, "", "", ""])),
    `summon minecraft:text_display ${at(itemPos(6, 8))} {text:{text:"${name} key pad"},billboard:"center"}`,
    `summon minecraft:interaction ${at(center(6, 8))} {width:0.5f,height:0.5f,response:0b}`,
  ];
  const functions = {
    [`${path}/prepare`]: [
      `summon minecraft:armor_stand ${at(origin)} {Tags:["${tags.actor}"],Invulnerable:1b,equipment:{head:{id:"minecraft:${gear}",count:1}}}`,
      `summon minecraft:armor_stand ${at(controlPos)} {Tags:["${tags.control}"],Invulnerable:1b,NoGravity:1b}`,
      `summon minecraft:marker ${at(via)} {Tags:["${tags.marker}"]}`,
      `${score} set ${inspected} ${objective} 0`,
      `setblock ${at(lamp)} minecraft:yellow_wool`,
      `${score} set ${phase} ${objective} 1`,
    ],
    [`${path}/route`]: [
      `tag ${stand} add ${moved}`,
      `data modify entity ${stand} NoGravity set value 1b`,
      `tp ${marker} ${at(target)}`,
      `execute at ${marker} run tp ${stand} ~ ~ ~ ${yaw} 0`,
      `setblock ${at(lamp)} minecraft:orange_wool`,
      `${score} set ${phase} ${objective} 2`,
    ],
    [`${path}/inspect`]: [
      `data modify entity ${stand} Pos set value [${destination.map((v) => `${v}d`).join(",")}]`,
      `execute store success score ${inspected} ${objective} run data get entity ${stand} equipment.head{id:"minecraft:${gear}"}.id`,
      `execute positioned ${at(destination)} if entity @e[type=minecraft:armor_stand,tag=${moved},distance=..0.1,nbt={NoGravity:1b}] if score ${inspected} ${objective} matches 1 run function ${path}/confirm`,
    ],
    [`${path}/confirm`]: [
      `setblock ${at(lamp)} minecraft:lime_wool`,
      `${score} set ${phase} ${objective} 3`,
    ],
    [`${path}/clear`]: [
      `kill @e[type=minecraft:armor_stand,tag=${tags.actor},tag=${moved}]`,
      `kill ${marker}`,
      `execute unless entity ${stand} positioned ${at(controlPos)} if entity @e[type=minecraft:armor_stand,tag=${tags.control},distance=..0.1] run function ${path}/await_key`,
    ],
    [`${path}/await_key`]: [
      `setblock ${at(lamp)} minecraft:blue_wool`,
      `${score} set ${phase} ${objective} 4`,
    ],
    [`${path}/reset`]: [
      `kill ${stand}`,
      `kill ${control}`,
      `kill ${marker}`,
      `${score} set ${inspected} ${objective} 0`,
      `setblock ${at(lamp)} minecraft:light_gray_wool`,
      `${score} set ${phase} ${objective} 0`,
    ],
    [`${path}/accept_key`]: [
      `kill ${accepted}`,
      `${score} add ${uses} ${objective} 1`,
      `fill ${at(gate)} ${at(gateTop)} minecraft:air`,
      `setblock ${at(lamp)} minecraft:cyan_wool`,
      `${score} set ${phase} ${objective} 5`,
    ],
  };
  const commandBlocks: ScenarioCommandBlock[] = [
    ...[when("0", "prepare"), when("1", "route"), when("2", "inspect"), when("3", "clear"), when("1..3", "reset")]
      .map((command, i): ScenarioCommandBlock => ({
        pos: p(buttons[i]!.pos[0], 2, floor), kind: "impulse", facing: "down", alwaysActive: false, command,
      })),
    {
      pos: p(4, 10, floor), kind: "repeat", facing: "down", alwaysActive: true,
      command: `execute ${work} if score ${phase} ${objective} matches 4 if entity ${accepted} unless entity ${rejected} run function ${path}/accept_key`,
    },
  ];
  const checkpoint = (step: string): Checkpoint => ({
    id: `room-${n}-${step}`,
    observe: {
      scores: ["repr_stage", objective],
      blocks: [gate, gateTop, lamp].map((from) => ({ from })),
      entityTags: Object.values(tags),
      entityPoses: [tags.actor, tags.control, tags.marker],
    },
    required: [
      stage, ...[phase, inspected, uses].map((holder) => `scores.${objective}.${holder}`),
      ...[gate, gateTop, lamp].map((pos) => `blocks.${pos.join(",")}`),
      "entities", ...[tags.actor, tags.control, tags.marker].map((tag) => `entityPoses.${tag}`),
    ],
  });

  const press = (i: number) => ({ button: buttons[i]!, ticks: 5 });
  const read = (step: string) => ({ checkpoint: checkpoint(step) });
  const drop = (type: string, amount: number) => ({
    input: {
      java: (java) => javaAction(java, {
        run: `summon minecraft:item ${at(pad)} {Tags:["${tags.key}"],NoGravity:1b,PickupDelay:32767s,Item:{id:"minecraft:${type}",count:${amount}}}`,
      }, []),
      bedrock: async (bds) => {
        const result = await bds.request("spawnItem", { type: `minecraft:${type}`, amount, pos: pad, tag: tags.key });
        if (!result.ok) throw new Error(`bedrock: spawn item: ${result.error}`);
      },
    },
  }) satisfies Section["steps"][number];
  const removeTestDrop = {
    input: {
      java: (java) => javaAction(java, { run: `kill @e[type=minecraft:item,tag=${tags.key}]` }, []),
      bedrock: async (bds) => {
        const result = await bds.exec(`kill @e[type=item,tag=${tags.key}]`);
        if (!result.ok) throw new Error(`bedrock: remove test item: ${result.error}`);
      },
    },
  } satisfies Section["steps"][number];
  const steps: Section["steps"] = [
    read("initial"),
    press(1), read("early"),
    press(0), read("prepared"),
    press(1), read("routed"),
    press(4), read("reset"),
    press(0), press(1), press(2), read("inspected"),
    press(3), read("ready"),
    drop(key, count - 1), { ticks: 5 }, read("wrong-count"), removeTestDrop, read("before-wrong-item"),
    drop("flint", count), { ticks: 5 }, read("wrong-item"), removeTestDrop, read("before-key"),
    drop(key, count), { ticks: 5 }, read("opened"),
    press(0), press(3), read("repeated"),
  ];
  return { phase, inspected, uses, gear, origin, controlPos, via, target, destination, yaw, tags, moved, gate, gateTop, lamp, setup, functions, commandBlocks, buttons, steps };
}

export const entityRooms = rooms.map(makeRoom);
const entrance: Vec3 = [2, walk, 53];
const completion: Vec3 = [5, floor, 18];

export const entitySection: Section = {
  id: "entities",
  bounds: { from: [0, floor, 18], to: [10, walk + 1, 53] },
  setup: [
    ...entityRooms.flatMap(({ setup }) => setup),
    `fill 3 ${floor} 60 4 ${floor} 60 minecraft:smooth_stone`,
    `fill 2 ${floor} 54 3 ${floor} 60 minecraft:smooth_stone`,
    `fill 1 ${walk} 53 9 ${walk + 1} 53 minecraft:polished_andesite`,
    `fill ${at(entrance)} 2 ${walk + 1} 53 minecraft:iron_block`,
  ],
  datapack: {
    functions: {
      ...Object.assign({}, ...entityRooms.map(({ functions }) => functions)),
      [`${namespace}/finish`]: [
        `setblock ${at(completion)} minecraft:gold_block`,
        `${score} set stage repr_stage 4`,
      ],
    },
  },
  commandBlocks: [
    ...entityRooms.flatMap(({ commandBlocks }) => commandBlocks),
    {
      pos: [4, floor, 18], kind: "repeat", facing: "down", alwaysActive: true,
      command: `execute if score stage repr_stage matches 3 if score room3 ${objective} matches 5 run function ${namespace}/finish`,
    },
  ],
  buttons: entityRooms.flatMap(({ buttons }) => buttons),
  start: { id: "entrance", observe: { scores: ["repr_stage"], blocks: [{ from: entrance }] }, required: [stage, `blocks.${entrance.join(",")}`] },
  steps: entityRooms.flatMap(({ steps }) => steps),
  finish: {
    id: "exit", observe: { scores: ["repr_stage", objective], blocks: [{ from: completion }] },
    required: [stage, `blocks.${completion.join(",")}`, ...entityRooms.map(({ uses }) => `scores.${objective}.${uses}`)],
  },
};

const setup = [
  `scoreboard objectives add ${objective} dummy`,
  ...entityRooms.flatMap(({ phase, inspected, uses }) =>
    [phase, inspected, uses].map((holder) => `${score} set ${holder} ${objective} 0`)),
];

export const entityMap: RepresentativeMap = {
  spawn: [5, walk, 52],
  setup: [
    "scoreboard objectives add repr_stage dummy", `${score} set stage repr_stage 3`, ...setup,
  ],
  sections: [{
    ...entitySection,
    setup: [...entitySection.setup, `fill ${at(entrance)} 2 ${walk + 1} 53 minecraft:air`],
  }],
};

export const representativeMap: RepresentativeMap = {
  ...blocksProgressAndCircuitsMap,
  setup: [...blocksProgressAndCircuitsMap.setup, ...setup],
  sections: [...blocksProgressAndCircuitsMap.sections, entitySection],
};
