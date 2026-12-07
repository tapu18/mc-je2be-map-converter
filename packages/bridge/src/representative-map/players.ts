import { bedrockTriggerInput, nbtToPlain, parseSnbt } from "@je2be/core";
import { waitBedrockTicks } from "../poc-kit.ts";
import { simulatedInput } from "../simulated-player.ts";
import { javaTicks } from "../scenario/run.ts";
import { observeJavaPlayers } from "../scenario/players.ts";
import type { PlayerState, Vec3 } from "../scenario/types.ts";
import type { Checkpoint, RepresentativeMap, Section } from "./run.ts";
import { representativeMap as previousMap } from "./entities.ts";

export const playerName = "ReprPlayer";
const fn = "representative:players";
const objective = "repr_player";
const set = (holder: string, value: number) => `scoreboard players set ${holder} ${objective} ${value}`;
const at = (pos: Vec3) => pos.join(" ");
const tag = "repr_player_actor";
const selector = "@a";
const text = (value: unknown): string => typeof value === "string" ? value : (value as {text?: string})?.text ?? "";
const check = (id: string, gate: Vec3, lamp: Vec3): Checkpoint => ({
  id,
  observe: { scores: ["repr_stage", objective], blocks: [gate, [gate[0], gate[1] + 1, gate[2]] as Vec3, lamp].map(from => ({from})),
    entityEffects: {[tag]: ["minecraft:speed"]} },
  required: ["scores.repr_stage.stage", `scores.${objective}`, `blocks.${gate.join(",")}`, `blocks.${gate[0]},${gate[1] + 1},${gate[2]}`, `blocks.${lamp.join(",")}`,
    `players.${playerName}`, `entityEffects.${tag}.minecraft:speed`],
  extra: {
    java: async java => {
      const state = (await observeJavaPlayers(java, [playerName]))[playerName]!;
      const response = await java.exec(`data get entity ${playerName} Inventory`);
      const items = nbtToPlain(parseSnbt(response.split(" has the following entity data: ")[1]!)) as {
        Slot: number; id: string; count: number; components?: Record<string, unknown>;
      }[];
      const mode = await java.exec(`data get entity ${playerName} playerGameType`);
      const number = Number(mode.split(" has the following entity data: ")[1]);
      if (!Number.isInteger(number) || number < 0 || number > 3) throw new Error(mode);
      state.gameMode = ["Survival", "Creative", "Adventure", "Spectator"][number]!;
      state.slots = items.map(item => ({slot: item.Slot, id: item.id, count: item.count,
        name: text(item.components?.["minecraft:custom_name"]),
        lore: ((item.components?.["minecraft:lore"] ?? []) as unknown[]).map(text),
      })).sort((a, b) => a.slot - b.slot);
      return {players: {[playerName]: state}};
    },
    bedrock: async bds => {
      const result = await bds.request<Record<string, PlayerState>>("playerState", {names: [playerName], details: true});
      if (!result.ok || !result.result) throw new Error(JSON.stringify(result));
      return {players: result.result};
    },
  },
});

export const playerRooms = [0, 1, 2].map(index => {
  const z = 20 + index * 10;
  const phase = `room${index + 1}`;
  const prefix = `${fn}/${phase}`;
  const gate: Vec3 = [38, -57, z + 7];
  const lamp: Vec3 = [38, -58, z + 6];
  const spawn: Vec3 = [38, -57, z + 1];
  const key = ["minecraft:emerald", "minecraft:diamond", "minecraft:amethyst_shard"][index]!;
  const name = `Relay tool ${index + 1}`;
  const lore = `Carry to station ${index + 1}`;
  const condition = (value: string | number) => `execute if score stage repr_stage matches 4 ${index ? `if score room${index} ${objective} matches 4 ` : ""}if score ${phase} ${objective} matches ${value}`;
  const button = (x: number, label: string) => ({pos: [x, -57, z + 3] as Vec3, facing: "up" as const, label});
  const buttons = [button(27, "Receive equipment"), button(30, "Use key"), button(33, "Restore mode"), button(44, "Reset station"), button(47, "Instructions")];
  const actions = ["equip", "use", "restore", "reset", "help"];
  const checkpoint = (id: string) => check(`${phase}-${id}`, gate, lamp);
  const press = (i: number): Section["steps"][number] => ({button: buttons[i]!, ticks: 4});
  const read = (id: string): Section["steps"][number] => ({checkpoint: checkpoint(id)});
  const trigger: Section["steps"][number] = {input: {
    java: async java => { await java.exec(`execute as ${playerName} run trigger repr_ready set 1`); await javaTicks(java, 4); },
    // The player runs the converted entry point /je2be:trigger as its source, as when typed in chat (#724).
    // Never replace the player input with a privileged score write.
    bedrock: async bds => {
      await simulatedInput(bds, {op: "command", name: playerName, command: bedrockTriggerInput("trigger repr_ready set 1")!});
      await waitBedrockTicks(bds, 4);
    },
  }};
  const functions = {
    [`${prefix}/equip`]: [
      `item replace entity @s hotbar.0 with minecraft:iron_sword[custom_name=${JSON.stringify({text: name})},lore=[${JSON.stringify({text: lore})}]] 1`,
      `item replace entity @s hotbar.1 with ${key} 2`,
      "clear @s minecraft:stone", "give @s minecraft:stone 3",
      `effect give @s minecraft:speed infinite ${index} true`,
      "gamemode adventure @s", `spawnpoint @s ${at(spawn)}`,
      "scoreboard players set @s repr_ready 0", "scoreboard players enable @s repr_ready",
      `title @s title ${JSON.stringify({text: `Station ${index + 1}`})}`,
      set(phase, 1),
    ],
    [`${prefix}/use`]: [
      `clear @s ${key} 1`,
      `setblock ${at(lamp)} minecraft:yellow_wool`, set(phase, 2),
    ],
    [`${prefix}/restore`]: [
      "effect clear @s minecraft:speed", "gamemode survival @s",
      `title @s actionbar ${JSON.stringify({score: {name: phase, objective}})}`,
      `setblock ${at(lamp)} minecraft:lime_wool`, set(phase, 3),
    ],
    [`${prefix}/reset`]: [
      "clear @s", "effect clear @s", "gamemode survival @s",
      `setblock ${at(lamp)} minecraft:light_gray_wool`, set(phase, 0),
    ],
    [`${prefix}/help`]: [
      `tellraw @s ${JSON.stringify({text: `Station ${index + 1}: receive, use, restore; /trigger repr_ready set 1.`})}`,
    ],
    [`${prefix}/complete`]: [
      `fill ${at(gate)} ${gate[0]} ${gate[1] + 1} ${gate[2]} minecraft:air`, set(phase, 4),
    ],
  };
  const steps: Section["steps"] = [
    {input: {java: async java => { await java.moveFakePlayer(playerName, spawn); }, bedrock: async bds => { await bds.exec(`tp ${playerName} ${at(spawn)}`); }}},
    press(4), press(1), press(2), read("early"), press(0), read("equipped"), press(0), read("equip-repeat"),
    press(3), read("reset"), press(0), read("reequipped"), press(1), read("used"), press(1), read("use-repeat"),
    press(2), read("restored"), trigger, read("complete"), trigger, press(0), press(1), press(2), press(3), read("repeat"),
  ];
  return {phase, key, name, lore, spawn, gate, lamp, functions, buttons, steps,
    commandBlocks: [
      ...buttons.map((b, i) => ({pos: [b.pos[0], -58, b.pos[2]] as Vec3, kind: "impulse" as const, facing: "up" as const, alwaysActive: false,
        command: `${condition(i === 1 ? 1 : i === 2 ? 2 : i === 3 ? "1..3" : i === 4 ? "0..3" : 0)} as ${selector} at @s run function ${prefix}/${actions[i]}`,
      })),
      {pos: [50, -58, z + 3] as Vec3, kind: "repeat" as const, facing: "up" as const, alwaysActive: true,
        command: `${condition(3)} as @a[scores={repr_ready=1}] run function ${prefix}/complete`},
    ],
    setup: [
      `fill 25 -58 ${z} 51 -58 ${z + 8} minecraft:smooth_stone`,
      `fill 25 -57 ${z + 7} 51 -56 ${z + 7} minecraft:polished_andesite`,
      `setblock ${at(gate)} minecraft:iron_block`, `setblock ${at(lamp)} minecraft:light_gray_wool`,
      `setblock 38 -57 ${z} minecraft:oak_sign{front_text:{messages:[{text:"Station ${index + 1}"},{text:"Receive / Use"},{text:"Restore / Ready"},{text:"/trigger repr_ready set 1"}]}}`,
    ],
  };
});

const setup = [
  `scoreboard objectives add ${objective} dummy`, "scoreboard objectives add repr_ready trigger",
  "scoreboard objectives setdisplay sidebar repr_player", ...playerRooms.map(r => set(r.phase, 0)),
];
export const playerSection: Section = {
  id: "players", bounds: {from: [24, -59, 18], to: [52, -55, 50]},
  setup: ["fill 25 -58 18 51 -58 50 minecraft:smooth_stone", ...playerRooms.flatMap(r => r.setup)],
  datapack: {functions: {
    ...Object.assign({}, ...playerRooms.map(r => r.functions)),
    [`${fn}/finish`]: ["scoreboard players set stage repr_stage 5", "setblock 38 -58 49 minecraft:gold_block", `title @a title ${JSON.stringify({text: "Player relay complete"})}`],
  }},
  commandBlocks: [...playerRooms.flatMap(r => r.commandBlocks), {
    pos: [50, -58, 49], kind: "repeat", facing: "up", alwaysActive: true,
    command: `execute if score stage repr_stage matches 4 ${playerRooms.map(r => `if score ${r.phase} ${objective} matches 4`).join(" ")} run function ${fn}/finish`,
  }],
  buttons: playerRooms.flatMap(r => r.buttons),
  start: {id: "initial", observe: {scores: ["repr_stage", objective]}, required: ["scores.repr_stage.stage", `scores.${objective}`]},
  steps: [{input: {
    java: async java => {await java.exec(`tag ${playerName} add ${tag}`); await java.exec(`gamemode survival ${playerName}`);},
    bedrock: async bds => {
      const tagged = await bds.exec(`tag ${playerName} add ${tag}`);
      if (!tagged.ok || tagged.result?.successCount !== 1) throw new Error(`bedrock: tag ${playerName}: ${JSON.stringify(tagged)}`);
      await bds.request("playerResetSpawn", {names: [playerName]});
    },
  }}, ...playerRooms.flatMap(r => r.steps)],
  finish: check("exit", playerRooms[2]!.gate, [38, -58, 49]),
};
export const playerMap: RepresentativeMap = {
  carpet: true, players: [playerName], spawn: [38, -57, 21],
  setup: ["scoreboard objectives add repr_stage dummy", "scoreboard players set stage repr_stage 4", ...setup],
  sections: [playerSection],
};
export const representativeMap: RepresentativeMap = {
  ...previousMap, carpet: true, players: [playerName], setup: [...previousMap.setup, ...setup, "fill 5 -58 16 38 -58 17 minecraft:smooth_stone"],
  sections: [...previousMap.sections, playerSection],
};
