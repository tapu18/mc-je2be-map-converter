import { waitBedrockTicks } from "../poc-kit.ts";
import { probe } from "../runtime-probe.ts";
import { javaAction, javaTicks } from "../scenario/run.ts";
import type { Vec3 } from "../scenario/types.ts";
import { simulatedInput } from "../simulated-player.ts";
import { observePlayerDetails, prepareRoomPlayer } from "./room-player.ts";
import type { Checkpoint, RepresentativeMap, Section } from "./run.ts";

export const dataPlayer = "ReprData";
const fn = "representative:data_room";
const objective = "repr_data";
const station = (filter = "") => `@a[x=12,y=-57,z=15,dx=17,dy=2,dz=2${filter}]`;
const chest = "18 -57 15";
const display = "@e[type=text_display,tag=repr_data_display,limit=1]";
const targetTag = "repr_data_switch";
const target = `@e[type=interaction,tag=${targetTag}]`;
const chestGate: Vec3 = [21, -57, 16];
const exit: Vec3 = [29, -57, 16];
const indicator: Vec3 = [28, -58, 16];
const holders = ["container", "text", "clicks", "pending", "owned", "held", "issued"];
const set = (holder: string, value: number) => `scoreboard players set ${holder} ${objective} ${value}`;
const shears = 'shears[custom_name={text:"Relay shears"},lore=[{text:"Keep this in your inventory"}],custom_data={relay:8}]';
const handle = 'wooden_sword[custom_name={text:"Relay handle"},lore=[{text:"Select this to open the passage"}],custom_data={relay:8}]';
const keyPath = 'Items[{Slot:0b,id:"minecraft:tripwire_hook",count:1}]';
const shearsNbt = 'Inventory:[{id:"minecraft:shears",components:{"minecraft:custom_data":{relay:8}}}]';
const handleNbt = 'SelectedItem:{id:"minecraft:wooden_sword",components:{"minecraft:custom_data":{relay:8}}}';
const text = '{text:"Key ready",color:"green"}';
const button = { pos: [16, -57, 16] as Vec3, facing: "up" as const, label: "Forge key" };

const checkpoint = (id: string): Checkpoint => ({
  id, observe: { scores: ["repr_stage", objective], blocks: [chestGate, exit, indicator].map(from => ({ from })) },
  extra: observePlayerDetails(dataPlayer),
  required: ["scores.repr_stage.stage", `scores.${objective}`, ...[chestGate, exit, indicator].map(p => `blocks.${p.join(",")}`), `players.${dataPlayer}.inventory`, `players.${dataPlayer}.slots`],
});
const read = (id: string) => ({ checkpoint: checkpoint(id) });
const selectHandle: Section["steps"][number] = { input: {
  java: async java => {
    await javaAction(java, { run: `player ${dataPlayer} hotbar 2` }, []);
    await javaTicks(java, 4);
  },
  bedrock: async bds => {
    await simulatedInput(bds, { op: "select", name: dataPlayer, slot: 1 });
    await waitBedrockTicks(bds, 4);
  },
} };

export const dataSection: Section = {
  id: "data-room",
  bounds: { from: [12, -59, 15], to: [29, -55, 17] },
  setup: [
    "fill 12 -58 15 29 -58 17 minecraft:smooth_stone",
    // The side walls leave one walkable lane through each gate.
    "fill 20 -57 15 29 -56 15 minecraft:polished_andesite",
    "fill 20 -57 17 29 -56 17 minecraft:polished_andesite",
    `setblock ${chest} minecraft:chest{Items:[{Slot:0b,id:"minecraft:stick",count:1}]}`,
    ...[chestGate, exit].map(([x, y, z]) => `fill ${x} ${y} ${z} ${x} ${y + 1} ${z} minecraft:iron_block`),
    `summon minecraft:text_display 18.5 -55.5 15.5 {Tags:["repr_data_display"],text:"Blank ready",billboard:"center"}`,
    `summon minecraft:interaction 24.5 -57 16.5 {Tags:["${targetTag}"],width:0.8f,height:1.2f,response:1b}`,
    "setblock 24 -58 16 minecraft:cyan_wool",
    'setblock 14 -57 15 minecraft:oak_sign[rotation=0]{front_text:{messages:["Forge key","Click cyan pad","Select handle",""]}}',
  ],
  commandBlocks: [{ pos: [16, -58, 16], kind: "impulse", facing: "up", alwaysActive: false,
    command: `execute if score stage repr_stage matches 7 run function ${fn}/forge` }],
  buttons: [button],
  datapack: { functions: {
    [`${fn}/forge`]: [
      `data modify block ${chest} Items[{Slot:0b,id:"minecraft:stick"}].id set value "minecraft:tripwire_hook"`,
      `execute if data block ${chest} ${keyPath} run function ${fn}/open_chest_gate`,
    ],
    [`${fn}/open_chest_gate`]: [
      set("container", 1),
      `fill 21 -57 16 21 -56 16 minecraft:air`,
      `data merge entity ${display} {text:${text}}`,
      `execute if data entity ${display} text${text}.text run ${set("text", 1)}`,
    ],
    [`${fn}/click`]: [
      `scoreboard players add clicks ${objective} 1`,
      "data remove entity @s interaction",
      `execute as ${station()} run function ${fn}/issue`,
    ],
    [`${fn}/issue`]: [
      `give @s ${shears}`,
      `item replace entity @s hotbar.1 with ${handle}`,
      set("issued", 1),
    ],
    [`${fn}/tick`]: [
      `execute unless score stage repr_stage matches 7 run return 0`,
      `execute if score container ${objective} matches 1 as ${target} if data entity @s interaction run function ${fn}/click`,
      `execute store success score pending ${objective} as ${target} if data entity @s interaction`,
      `execute if entity ${station(`,nbt={${shearsNbt}}`)} run ${set("owned", 1)}`,
      `execute if entity ${station(`,nbt={${shearsNbt},${handleNbt}}`)} run function ${fn}/exit`,
    ],
    [`${fn}/exit`]: [
      set("held", 1),
      "fill 29 -57 16 29 -56 16 minecraft:air",
      `setblock ${indicator.join(" ")} minecraft:gold_block`,
      "scoreboard players set stage repr_stage 8",
    ],
  }, functionTags: { "minecraft:tick": { values: [`${fn}/tick`] } } },
  prepare: prepareRoomPlayer(dataPlayer, [15, -57, 16]),
  start: checkpoint("initial"),
  steps: [
    { button, ticks: 4 }, read("forged"),
    { input: {
      java: async java => {
        await java.moveFakePlayer(dataPlayer, [22.5, -57, 16.5]);
        await java.exec(`player ${dataPlayer} look at 24.5 -56 16.5`);
        await java.exec(`player ${dataPlayer} use once`);
        await javaTicks(java, 6);
      },
      bedrock: async bds => {
        const moved = await bds.exec(`tp ${dataPlayer} 22.5 -57 16.5 facing 24.5 -56 16.5`);
        if (!moved.ok) throw new Error(JSON.stringify(moved));
        if (await simulatedInput(bds, { op: "interact", name: dataPlayer, tag: targetTag }) !== true) {
          throw new Error("Interaction with the cyan pad failed");
        }
        // GameTest omits the event that a real client sends (#409/#732).
        await probe(bds, "interact", { name: dataPlayer, tag: targetTag });
        await waitBedrockTicks(bds, 6);
      },
    } },
    read("wrong-slot"), { ticks: 8 }, read("click-cleared"),
    selectHandle,
  ],
  finish: checkpoint("exit"),
};

export const dataSetup = [`scoreboard objectives add ${objective} dummy`, ...holders.map(h => set(h, 0))];
export const dataMap: RepresentativeMap = {
  carpet: true, players: [dataPlayer], spawn: [15, -57, 16],
  setup: ["scoreboard objectives add repr_stage dummy", "scoreboard players set stage repr_stage 7", ...dataSetup],
  sections: [dataSection],
};
