import type { BedrockServer } from "../bedrock.ts";
import { dumpJavaWorld } from "../java-dump.ts";
import type { JavaServer } from "../java.ts";
import type { PlaytestButton } from "../playtest.ts";
import type { NormalizedState, ScenarioCommandBlock, Vec3 } from "../scenario/types.ts";
import type { RepresentativeMap, Section } from "./run.ts";

const floor = -58;
const walk = floor + 1;
const stage = "scoreboard players";
const fn = "representative:blocks";
const lever = (powered: boolean) => `minecraft:lever[face=floor,facing=north,powered=${powered}]`;
const plate = (powered: boolean) => `minecraft:stone_pressure_plate[powered=${powered}]`;
const door = (half: "lower" | "upper", open: boolean) =>
  `minecraft:iron_door[facing=east,half=${half},hinge=left,open=${open},powered=false]`;

const materials = [
  ["Copper", "waxed_cut_copper", "waxed_exposed_cut_copper", "waxed_weathered_cut_copper", 1],
  ["Slate", "deepslate_tiles", "polished_deepslate", "chiseled_deepslate", 2],
  ["Garden", "moss_block", "mossy_cobblestone", "mossy_stone_bricks", 2],
  ["Kiln", "bricks", "mud_bricks", "packed_mud", 1],
  ["Quartz", "quartz_bricks", "quartz_block", "chiseled_quartz_block", 2],
  ["Archive", "purpur_block", "end_stone_bricks", "end_stone", 1],
] as const;

export const blockClues = materials.map(([name, , , , correct]) => ({
  sign: [name, "Lower both first", "Read the ledger", "Then lift one"],
  book: [`0 - Lower both levers.\n${correct} - Lift lever ${correct} only.`],
}));

type Step = Section["steps"][number];
type Checkpoint = Section["start"];

function setInput(pos: Vec3, javaBlock: string, bedrockBlock: string): Step {
  const at = pos.join(" ");
  return { input: {
    java: async (server: JavaServer) => {
      const result = await server.exec(`setblock ${at} ${javaBlock}`);
      if (!result.includes("Changed the block")) throw new Error(`Java input ${at}: ${result}`);
    },
    bedrock: async (server: BedrockServer) => {
      const result = await server.exec(`setblock ${at} ${bedrockBlock}`);
      if (!result.ok) throw new Error(`BE input ${at}: ${result.error}`);
    },
  } };
}

function setLever(pos: Vec3, powered: boolean): Step {
  return setInput(pos, lever(powered), `lever ["lever_direction"="up_north_south","open_bit"=${powered}]`);
}

function setPlate(pos: Vec3, powered: boolean): Step {
  return setInput(pos, plate(powered), `stone_pressure_plate ["redstone_signal"=${powered ? 15 : 0}]`);
}

function room(index: number) {
  const [name, trim, bridgeA, bridgeB, correct] = materials[index]!;
  const clue = blockClues[index]!;
  const last = index === materials.length - 1;
  const base = 1 + index * 9;
  const p = (x: number, y: number, z: number): Vec3 => [base + x, y, z];
  const at = (x: number, y: number, z: number) => p(x, y, z).join(" ");
  const path = `${fn}/${index + 1}`;
  const sign = p(1, walk, 10);
  const lectern = p(1, walk, 11);
  const levers = [p(3, walk, 6), p(3, walk, 10)];
  const pressure = p(6, walk, 8);
  const gate = p(8, walk, 8);
  const button: PlaytestButton = { label: `${name} ledger`, pos: p(0, walk, 7), facing: "south" };
  const bridge = [bridgeA, bridgeB, bridgeA] as const;
  const pattern = [trim, bridgeA, bridgeB] as const;
  const bridgePositions = bridge.flatMap((_, lane) => [p(4, floor, 7 + lane), p(5, floor, 7 + lane)]);
  const passagePositions = pattern.map((_, lane) => p(8, floor, 7 + lane));
  const doorPositions = [p(2, walk, 8), p(2, walk + 1, 8)];
  const gatePositions = [gate, p(8, walk + 1, 8)];
  const goodLever = levers[correct - 1]!;
  const badLever = levers[2 - correct]!;
  const goodLeverRaised = `block ${goodLever.join(" ")} minecraft:lever[powered=true]`;
  const badLeverAt = badLever.join(" ");
  const correctLevers = `if ${goodLeverRaised} if block ${badLeverAt} minecraft:lever[powered=false]`;
  const openDoor = `if block ${at(2, walk, 8)} minecraft:iron_door[open=true]`;
  const closedGate = `if block ${gate.join(" ")} minecraft:chiseled_stone_bricks`;
  const bridgeReady = bridgePositions.map((pos, i) => `if block ${pos.join(" ")} minecraft:${bridge[Math.floor(i / 2)]}`).join(" ");
  const patternReady = `if blocks ${at(7, floor, 5)} ${at(7, floor, 7)} ${at(8, floor, 7)} all`;
  const signNbt = `{front_text:{messages:${JSON.stringify(clue.sign)}},is_waxed:1b}`;
  const bookNbt = `{Book:{id:"minecraft:written_book",count:1,components:{"minecraft:written_book_content":{title:${JSON.stringify(name)},author:"The keeper",pages:[{raw:${JSON.stringify(clue.book[0])}}]}}},Page:0}`;

  const functions = {
    [`${path}/book`]: [
      `setblock ${lectern.join(" ")} minecraft:lectern[facing=west,has_book=true]${bookNbt} keep`,
    ],
    [`${path}/clues`]: [
      `setblock ${at(1, floor, 10)} minecraft:${trim}`,
      `setblock ${at(1, floor, 11)} minecraft:${trim}`,
      ...pattern.map((id, i) => `setblock ${at(0, floor, 7 + i)} minecraft:${id}`),
      `setblock ${at(0, walk + 2, 8)} minecraft:sea_lantern`,
    ],
    [`${path}/door`]: [
      `setblock ${at(2, walk + 1, 8)} ${door("upper", true)}`,
      `setblock ${at(2, walk, 8)} ${door("lower", true)}`,
      ...pattern.map((id, i) => `setblock ${at(2, floor, 7 + i)} minecraft:${id}`),
      `setblock ${at(2, walk + 2, 8)} minecraft:sea_lantern`,
    ],
    [`${path}/bridge`]: [
      ...bridge.map((id, i) => `fill ${at(4, floor, 7 + i)} ${at(5, floor, 7 + i)} minecraft:${id} replace minecraft:air`),
      ...[6, 10].flatMap((z) => [4, 5].map((x) => `setblock ${at(x, walk + 1, z)} minecraft:${trim}`)),
      `setblock ${at(3, floor, 8)} minecraft:lime_terracotta`,
      `setblock ${at(4, walk + 2, 6)} minecraft:sea_lantern`,
      `setblock ${at(5, walk + 2, 10)} minecraft:sea_lantern`,
    ],
    [`${path}/retract`]: [
      ...bridge.map((id, i) => `fill ${at(4, floor, 7 + i)} ${at(5, floor, 7 + i)} minecraft:air replace minecraft:${id}`),
      ...[6, 10].flatMap((z) => [4, 5].map((x) => `setblock ${at(x, walk + 1, z)} minecraft:stone_bricks`)),
      `setblock ${at(3, floor, 8)} minecraft:red_terracotta`,
      `setblock ${at(4, walk + 2, 6)} minecraft:stone_bricks`,
      `setblock ${at(5, walk + 2, 10)} minecraft:stone_bricks`,
    ],
    [`${path}/copy`]: [
      ...pattern.map((_, i) => `clone ${at(7, floor, 5 + i)} ${at(7, floor, 5 + i)} ${at(8, floor, 7 + i)} replace normal`),
      `clone ${at(7, floor, 5)} ${at(7, floor, 7)} ${at(7, floor, 11)} masked normal`,
      `setblock ${at(7, walk + 2, 8)} minecraft:sea_lantern`,
    ],
    [`${path}/passage`]: [
      `fill ${at(8, walk, 8)} ${at(8, walk + 1, 8)} minecraft:air replace minecraft:chiseled_stone_bricks`,
      `setblock ${at(8, walk + 2, 8)} minecraft:sea_lantern`,
      ...pattern.map((_, i) => `clone ${at(7, floor, 5 + i)} ${at(7, floor, 5 + i)} ${at(8, walk + 1, 5 + i)}`),
      ...[5, 11].flatMap((z) => [
        `fill ${at(8, walk, z)} ${at(8, walk + 1, z)} minecraft:${trim} replace minecraft:stone_bricks`,
        `setblock ${at(8, walk + 2, z)} minecraft:ochre_froglight`,
      ]),
    ],
  };

  const cb = (x: number, y: number, z: number, kind: ScenarioCommandBlock["kind"],
    facing: ScenarioCommandBlock["facing"], command: string, alwaysActive = true): ScenarioCommandBlock =>
    ({ pos: p(x, y, z), kind, facing, command, alwaysActive });
  // Each clue has its own impulse block so neither placement gates the other.
  // The floor marker guards the remaining setup independently of impulse execution order.
  const commandBlocks = [
    cb(0, walk - 1, 7, "impulse", "down", `function ${path}/book`, false),
    cb(0, walk + 1, 7, "impulse", "up", `setblock ${sign.join(" ")} minecraft:oak_sign[rotation=4]${signNbt} keep`, false),
    cb(0, walk, 6, "impulse", "north", `execute if block ${at(1, floor, 10)} minecraft:smooth_stone run function ${path}/clues`, false),
    cb(0, walk, 5, "chain", "north", `execute if block ${lectern.join(" ")} lectern[has_book=true] if block ${at(2, walk, 8)} minecraft:iron_door[open=false] run function ${path}/door`),
    cb(0, walk, 4, "chain", "north", `execute ${openDoor} run setblock ~ ~-1 ~ minecraft:${trim}`),
    cb(3, floor - 1, 6, "repeat", "north", `execute ${openDoor} ${closedGate} ${correctLevers} if block ${at(3, floor, 8)} red_terracotta run function ${path}/bridge`),
    cb(3, floor - 1, 5, "chain", "north", `execute ${closedGate} if block ${at(3, floor, 8)} lime_terracotta unless ${goodLeverRaised} run function ${path}/retract`),
    cb(3, floor - 1, 4, "chain", "north", `execute ${closedGate} if block ${at(3, floor, 8)} lime_terracotta if block ${badLeverAt} minecraft:lever[powered=true] run function ${path}/retract`),
    cb(6, floor, 8, "impulse", "south", `execute ${closedGate} ${correctLevers} ${bridgeReady} run function ${path}/copy`, false),
    cb(6, floor, 9, "chain", "south", `execute ${correctLevers} ${patternReady} ${closedGate} run function ${path}/passage`),
    cb(6, floor, 10, "chain", "south", `execute if block ${gate.join(" ")} air run setblock ~ ~1 ~ minecraft:${trim}`),
    ...(last ? [cb(6, floor, 11, "chain", "south", `execute if score stage repr_stage matches 0 if block ${gate.join(" ")} air run function ${fn}/finish`)] : []),
  ];

  const setup = [
    `fill ${at(0, floor - 1, 2)} ${at(8, floor - 1, 14)} minecraft:smooth_stone`,
    `fill ${at(0, floor, 2)} ${at(8, floor, 14)} minecraft:smooth_stone`,
    ...[2, 14].map((z) => `fill ${at(0, walk, z)} ${at(8, walk + 2, z)} minecraft:stone_bricks`),
    ...[2, 8].map((x) => `fill ${at(x, walk, 3)} ${at(x, walk + 2, 13)} minecraft:stone_bricks`),
    `fill ${at(2, walk, 8)} ${at(2, walk + 1, 8)} minecraft:air`,
    `setblock ${at(2, walk + 1, 8)} ${door("upper", false)}`,
    `setblock ${at(2, walk, 8)} ${door("lower", false)}`,
    `fill ${gate.join(" ")} ${at(8, walk + 1, 8)} minecraft:chiseled_stone_bricks`,
    `fill ${at(4, floor, 7)} ${at(5, floor, 9)} minecraft:air`,
    ...[[3, 6], [10, 13]].map(([a, b]) => `fill ${at(4, walk, a!)} ${at(5, walk + 2, b!)} minecraft:stone_bricks`),
    ...levers.map((pos) => `setblock ${pos.join(" ")} ${lever(false)}`),
    ...levers.map(([x, , z], i) => {
      const message = JSON.stringify([`Lever ${i + 1}`, "", "", ""]);
      return `setblock ${x} ${walk} ${z + (i === 0 ? -1 : 1)} minecraft:oak_sign[rotation=4]{front_text:{messages:${message}},is_waxed:1b}`;
    }),
    `setblock ${pressure.join(" ")} ${plate(false)}`,
    `setblock ${at(3, floor, 8)} minecraft:red_terracotta`,
    ...pattern.map((block, i) => `setblock ${at(7, floor, 5 + i)} minecraft:${block}`),
  ];

  const checkpoint = (id: string, positions: Vec3[], text = false): Checkpoint => ({
    id: `${index + 1}-${id}`,
    observe: { scores: ["repr_stage"], blocks: positions.map((from) => ({ from })) },
    required: ["scores.repr_stage.stage", ...positions.flatMap((pos) => {
      const key = `blocks.${pos.join(",")}`;
      // BE の扉とレバーは Java の全状態に戻せない（#508）。成功条件に要る状態だけを必須にする
      if (doorPositions.some((d) => d.join() === pos.join())) return [`${key}.half`, `${key}.open`];
      if (levers.some((l) => l.join() === pos.join())) return [`${key}.powered`];
      return [key];
    }),
      ...(text ? [`blockText.${sign.join(",")}`, `blockText.${lectern.join(",")}`] : [])],
    ...(text ? { extra: {
      java: async (server: JavaServer) => {
        const blocks = dumpJavaWorld(server.worldDirectory, { blocks: { from: sign, to: lectern } }).blocks!;
        const signData = blocks[0]?.nbt as { front_text?: { messages: unknown[] } } | undefined;
        const bookData = blocks[1]?.nbt as { Book?: { components?: {
          "minecraft:written_book_content"?: { pages: { raw: unknown }[] };
        } } } | undefined;
        return { blockText: {
          [sign.join(",")]: signData?.front_text?.messages ?? null,
          [lectern.join(",")]: bookData?.Book?.components?.["minecraft:written_book_content"]?.pages.map((page) => page.raw) ?? null,
        } };
      },
      bedrock: async (server: BedrockServer) => {
        const response = await server.request<NonNullable<NormalizedState["blockText"]>>("blockText", { positions: [sign, lectern] });
        if (!response.ok || !response.result) throw new Error(`BE clue observation: ${response.error}`);
        return { blockText: response.result };
      },
    } } : {}),
  });

  const closed = [...doorPositions, ...bridgePositions, ...gatePositions];
  const afterPlate = [...bridgePositions, ...gatePositions, ...passagePositions];
  const start = checkpoint("before-button", [...closed, sign, lectern], true);
  const finish = checkpoint("passage", afterPlate);
  const steps: Step[] = [
    { button, ticks: 25 },
    { checkpoint: checkpoint("clues", [...doorPositions, sign, lectern], true) },
    setLever(badLever, true),
    setPlate(pressure, true),
    { ticks: 4 },
    { checkpoint: checkpoint("wrong-lever", [...levers, ...afterPlate]) },
    setPlate(pressure, false),
    setLever(badLever, false),
    setLever(goodLever, true),
    { ticks: 4 },
    { checkpoint: checkpoint("bridge", [...bridgePositions, ...gatePositions]) },
    setLever(badLever, true),
    { ticks: 4 },
    { checkpoint: checkpoint("bridge-retracted", afterPlate) },
    setLever(badLever, false),
    { ticks: 4 },
    setPlate(pressure, true),
    { ticks: 4 },
  ];

  return { setup, functions, commandBlocks, button, start, steps, finish, sign, lectern, levers, bridgePositions, bridge, gatePositions, passagePositions, pattern, doorPositions, pressure };
}

export const blockRooms = materials.map((_, i) => room(i));
const lastRoom = blockRooms.at(-1)!;
const completed = [55, walk, 8] satisfies Vec3;

export const blockSection: Section = {
  id: "blocks",
  bounds: { from: [0, floor - 1, 2], to: [55, walk + 2, 14] },
  setup: [
    `fill 0 ${floor} 2 0 ${floor} 14 minecraft:smooth_stone`,
    ...blockRooms.flatMap(({ setup }) => setup),
    `fill 55 ${floor} 7 55 ${floor} 9 minecraft:smooth_stone`,
    `setblock ${completed.join(" ")} minecraft:chiseled_stone_bricks`,
  ],
  datapack: { functions: {
    ...Object.assign({}, ...blockRooms.map(({ functions }) => functions)),
    [`${fn}/finish`]: [
      `${stage} add stage repr_stage 1`,
      `setblock ${completed.join(" ")} minecraft:air`,
    ],
  } },
  commandBlocks: blockRooms.flatMap(({ commandBlocks }) => commandBlocks),
  buttons: blockRooms.map(({ button }) => button),
  start: blockRooms[0]!.start,
  steps: [
    ...blockRooms.flatMap(({ start, steps, finish }, i) => [
      ...(i === 0 ? [] : [{ checkpoint: start }]), ...steps, { checkpoint: finish },
    ]),
    setPlate(lastRoom.pressure, false),
    { ticks: 4 },
    setPlate(lastRoom.pressure, true),
    { ticks: 4 },
  ],
  finish: {
    id: "after-repeat-input",
    observe: { scores: ["repr_stage"], blocks: [{ from: completed }] },
    required: ["scores.repr_stage.stage", `blocks.${completed.join(",")}`],
  },
};

export const blockMap: RepresentativeMap = {
  spawn: [1, walk, 8],
  setup: ["gamerule minecraft:respawn_radius 0", "scoreboard objectives add repr_stage dummy", `${stage} set stage repr_stage 0`],
  sections: [blockSection],
};
