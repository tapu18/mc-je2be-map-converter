import { bedrockTriggerInput } from "@je2be/core";
import { waitBedrockTicks } from "../poc-kit.ts";
import { simulatedInput } from "../simulated-player.ts";
import { javaTicks } from "../scenario/run.ts";
import type { Vec3 } from "../scenario/types.ts";
import type { Checkpoint, RepresentativeMap, Section } from "./run.ts";
import { representativeMap as previousMap } from "./advancements.ts";

const bot = "ReprClick";
const fn = "representative:click_ui";
const objective = "repr_click";
export const clickUiGate: Vec3 = [15, -57, 20];
export const clickUiSign: Vec3 = [14, -57, 24];
const gold: Vec3 = [15, -58, 19];
const holders = ["chat", "sign", "direct", "rewards", "cleared", "actor"];
const set = (holder: string, value: number) => `scoreboard players set ${holder} ${objective} ${value}`;
const event = (command: string) => ({ action: "run_command", command: `/${command}` });
export const clickUiChoices = [
  { text: "[Open chat route]", click_event: event("trigger repr_choice set 1") },
  { text: "[Run relay function]", click_event: event(`function ${fn}/direct`) },
];
const checkpoint = (id: string): Checkpoint => ({
  id,
  observe: { scores: ["repr_stage", objective], blocks: [clickUiGate, gold].map(from => ({ from })) },
  required: ["scores.repr_stage.stage", ...holders.map(h => `scores.${objective}.${h}`),
    ...[clickUiGate, gold].map(p => `blocks.${p.join(",")}`)],
});

// Carpet has block use, but no chat GUI. For chat only, replay the selected
// command as/at the player. This does not test packet delivery or permissions.
// #415 measures OP permissions; #421 must check the actual chat UI.
// BDS has the same replay for functions: the converted function runs through the
// runtime launcher as/at the GameTest player. A `trigger` runs the converted
// player entry point /je2be:trigger with the GameTest player as its source (#724);
// the converted form choice itself cannot be answered by a GameTest player (#590).
// Never manufacture the expected scores with privileged BDS commands.
const command = (run: string): Section["steps"][number] => ({ input: {
  java: async java => { await java.exec(`execute as ${bot} at @s run ${run}`); await javaTicks(java, 3); },
  bedrock: async bds => {
    const call = /^function (\S+)$/.exec(run);
    const trigger = bedrockTriggerInput(run);
    if (trigger) await simulatedInput(bds, { op: "command", name: bot, command: trigger });
    else if (call) {
      const launch = `execute as ${bot} at @s run je2be:run ${JSON.stringify(call[1])} ~ ~ ~ ^ ^ ^1 overworld @s`;
      const result = await bds.exec(launch);
      // A function ending in a native command reports an unknown outcome (successCount 0); the checkpoints judge it.
      if (!result.ok) throw new Error(`${launch}: ${JSON.stringify(result)}`);
    }
    await waitBedrockTicks(bds, 3);
  },
} });
const useSign: Section["steps"][number] = { input: {
  java: async java => {
    await java.moveFakePlayer(bot, [14.5, -57, 26.5]);
    await java.rightClickFakePlayer(bot, [14.5, -56.2, 24.5]);
    await javaTicks(java, 5);
  },
  // The GameTest player stands where the Java player does and right-clicks the converted sign's
  // south face (#589, #746); the converted click runs from playerInteractWithBlock.
  bedrock: async bds => {
    const moved = await bds.exec(`tp ${bot} 14.5 -57 26.5 180 0`);
    if (!moved.ok || moved.result?.successCount !== 1) throw new Error(JSON.stringify(moved));
    await waitBedrockTicks(bds, 2);
    const [x, y, z] = clickUiSign;
    await simulatedInput(bds, { op: "useOnBlock", name: bot, item: "minecraft:stick", block: { x, y, z }, face: "South", faceLocation: { x: 0.5, y: 0.5, z: 0.5 } });
    await waitBedrockTicks(bds, 5);
  },
} };
const selected = (index: number) => command(clickUiChoices[index]!.click_event.command.slice(1));
const read = (id: string) => ({ checkpoint: checkpoint(id) });

export const clickUiSection: Section = {
  id: "click-ui",
  bounds: { from: [12, -59, 18], to: [22, -55, 28] },
  setup: [
    "fill 12 -58 18 22 -58 28 minecraft:smooth_stone",
    "fill 12 -57 18 22 -56 18 minecraft:polished_andesite",
    `setblock ${clickUiGate.join(" ")} minecraft:iron_block`,
    `setblock ${gold.join(" ")} minecraft:light_gray_wool`,
    `setblock ${clickUiSign.join(" ")} minecraft:oak_sign[rotation=0]{is_waxed:1b,allow_op_features:1b,front_text:{messages:[${JSON.stringify({ text: "Open sign route", click_event: event(`function ${fn}/sign`) })},{text:""},{text:""},{text:""}]}}`,
  ],
  datapack: { functions: {
    [`${fn}/menu`]: [
      "scoreboard players enable @s repr_choice",
      `tellraw @s ${JSON.stringify(clickUiChoices)}`,
    ],
    [`${fn}/chat`]: [set("chat", 1)],
    [`${fn}/sign`]: [
      `execute if score stage repr_stage matches 6 if score sign ${objective} matches 0 run ${set("sign", 2)}`,
    ],
    [`${fn}/direct`]: [
      `execute if score stage repr_stage matches 6 if score direct ${objective} matches 0 run function ${fn}/reward`,
    ],
    [`${fn}/reward`]: [
      set("direct", 3), `scoreboard players add rewards ${objective} 1`,
      // @s proves that the selected function is executed by the player.
      `execute if entity @s[type=minecraft:player] run ${set("actor", 1)}`,
    ],
    [`${fn}/finish`]: [
      `setblock ${clickUiGate.join(" ")} minecraft:air`,
      `setblock ${gold.join(" ")} minecraft:gold_block`,
      set("cleared", 1), "scoreboard players set stage repr_stage 7",
    ],
    [`${fn}/tick`]: [
      `execute if score stage repr_stage matches 6 as @a[scores={repr_choice=1}] run function ${fn}/chat`,
      "scoreboard players set @a[scores={repr_choice=1..}] repr_choice 0",
      `execute if score stage repr_stage matches 6 if score chat ${objective} matches 1 if score sign ${objective} matches 2 if score direct ${objective} matches 3 run function ${fn}/finish`,
    ],
  }, functionTags: { "minecraft:tick": { values: [`${fn}/tick`] } } },
  commandBlocks: [{
    pos: [20, -58, 26], kind: "impulse", facing: "up", alwaysActive: false,
    command: `execute as @a at @s run function ${fn}/menu`,
  }],
  buttons: [{ pos: [20, -57, 26], facing: "up", label: "Show choices" }],
  start: checkpoint("initial"),
  steps: [
    { input: { java: async java => {
      await java.moveFakePlayer(bot, [18.5, -57, 26.5]);
      await java.exec(`op ${bot}`);
      await java.exec(set("chat", 0));
    }, bedrock: async bds => {
      const moved = await bds.exec(`tp ${bot} 18.5 -57 26.5`);
      if (!moved.ok || moved.result?.successCount !== 1) throw new Error(JSON.stringify(moved));
    } } },
    { button: { pos: [20, -57, 26], facing: "up", label: "Show choices" }, ticks: 3 },
    command("trigger repr_choice set 9"), read("invalid"),
    selected(0), read("locked-after-invalid"),
    command(`function ${fn}/menu`), selected(0), read("chat"),
    selected(0), read("chat-repeat"),
    selected(1), read("direct"),
    selected(1), read("direct-repeat"),
    useSign, read("sign"), useSign,
    selected(1), command(`function ${fn}/menu`),
    selected(0), read("completed-repeat"),
  ],
  finish: checkpoint("exit"),
};

const setup = [
  `scoreboard objectives add ${objective} dummy`,
  "scoreboard objectives add repr_choice trigger",
  ...holders.map(h => set(h, 0)),
];
export const clickUiMap: RepresentativeMap = {
  carpet: true, players: [bot],
  spawn: [18, -57, 26],
  setup: ["scoreboard objectives add repr_stage dummy", "scoreboard players set stage repr_stage 6", ...setup],
  sections: [clickUiSection],
};
/** All seven sections (#402, #420). */
export const representativeMap: RepresentativeMap = {
  ...previousMap, players: [...previousMap.players ?? [], bot], setup: [...previousMap.setup, ...setup],
  sections: [...previousMap.sections, clickUiSection],
};
