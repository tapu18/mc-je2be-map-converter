import type { BedrockServer } from "../bedrock.ts";
import { waitBedrockTicks } from "../poc-kit.ts";
import { simulatedInput } from "../simulated-player.ts";
import { probe } from "../runtime-probe.ts";
import { observeJavaPlayers } from "../scenario/players.ts";
import { javaAction, javaTicks } from "../scenario/run.ts";
import type { Vec3, ScenarioDatapack } from "../scenario/types.ts";
import type { Checkpoint, RepresentativeMap, Section } from "./run.ts";
import { representativeMap as previousMap } from "./players.ts";

export const advancementPlayer = "ReprAdvance";
const bot = advancementPlayer;
const fn = "representative:advancements";
const objective = "repr_adv";
const target = "@e[type=interaction,tag=repr_adv_target,limit=1]";
export const advancementGate: Vec3 = [17, -57, 30];
const top: Vec3 = [17, -56, 30];
const gold: Vec3 = [17, -58, 31];
const holders = ["flag", "rewards", "inventory", "using", "location", "consume", "click", "interaction", "attack"];
const set = (h: string, n: number) => `scoreboard players set ${h} ${objective} ${n}`;
const ids = ["flag", "inventory", "using", "location", "consume", "click"];
const inStation = {type: "minecraft:entity_properties", entity: "this", predicate: {"minecraft:location": {
  position: {x: {min: 12, max: 22}, y: {min: -57, max: -54}, z: {min: 30, max: 50}},
}}};
const advancement = (trigger: string, conditions: Record<string, unknown> = {}) => ({
  criteria: {test: {trigger: `minecraft:${trigger}`, conditions: trigger === "impossible" ? conditions : {player: inStation, ...conditions}}},
});
const definitions = {
  flag: advancement("impossible"),
  inventory: advancement("inventory_changed", {items: [{items: "minecraft:emerald"}]}),
  using: advancement("using_item", {item: {items: "minecraft:bow"}}),
  location: advancement("location", {player: {type: "minecraft:entity_properties", entity: "this", predicate: {"minecraft:location": {position: {x: {min: 19, max: 21}, y: {min: -57, max: -56}, z: {min: 39, max: 41}}}}}}),
  consume: advancement("consume_item", {item: {items: "minecraft:apple"}}),
  click: advancement("player_interacted_with_entity", {entity: {type: "minecraft:entity_properties", entity: "this", predicate: {"minecraft:entity_type": "minecraft:interaction", "minecraft:nbt": '{Tags:["repr_adv_target"]}'}}}),
};
const advancements: NonNullable<ScenarioDatapack["advancements"]> = Object.fromEntries(ids.map(id => [
  `${fn}/${id}`, {...definitions[id as keyof typeof definitions], rewards: {function: `${fn}/reward_${id}`}},
]));
const functions: ScenarioDatapack["functions"] = {
  [`${fn}/grant`]: [`advancement grant @s only ${fn}/flag`],
  [`${fn}/revoke`]: [`advancement revoke @s only ${fn}/flag`],
  [`${fn}/reward_flag`]: [`scoreboard players add rewards ${objective} 1`],
  ...Object.fromEntries(ids.slice(1).map(id => [`${fn}/reward_${id}`, [set(id, 1)]])),
  [`${fn}/interaction`]: [`scoreboard players add interaction ${objective} 1`, "data remove entity @s interaction"],
  [`${fn}/attack`]: [`scoreboard players add attack ${objective} 1`, "data remove entity @s attack"],
  [`${fn}/tick`]: [
    set("flag", 0), `execute if entity @a[advancements={${fn}/flag=true}] run ${set("flag", 1)}`,
    `execute if score stage repr_stage matches 5 as ${target} if data entity @s interaction run function ${fn}/interaction`,
    `execute if score stage repr_stage matches 5 as ${target} if data entity @s attack run function ${fn}/attack`,
    `execute if score stage repr_stage matches 5 if score flag ${objective} matches 1 if score rewards ${objective} matches 2.. ${["inventory", "using", "location", "consume", "interaction", "attack"].map(h => `if score ${h} ${objective} matches 1..`).join(" ")} run function ${fn}/finish`,
  ],
  [`${fn}/finish`]: [`setblock ${advancementGate.join(" ")} minecraft:air`, `setblock ${top.join(" ")} minecraft:air`, `setblock ${gold.join(" ")} minecraft:gold_block`, "scoreboard players set stage repr_stage 6"],
  // A client can reset the station and replay the entire route, including rewards.
  [`${fn}/reset`]: [
    ...ids.map(id => `advancement revoke @s only ${fn}/${id}`), ...holders.map(h => set(h, 0)),
    "clear @s", "give @s minecraft:bow", "give @s minecraft:arrow", "give @s minecraft:apple", "give @s minecraft:emerald",
    `data remove entity ${target} interaction`, `data remove entity ${target} attack`,
    `setblock ${advancementGate.join(" ")} minecraft:iron_block`, `setblock ${top.join(" ")} minecraft:iron_block`, `setblock ${gold.join(" ")} minecraft:light_gray_wool`,
    "scoreboard players set stage repr_stage 5",
  ],
};
// After the target click, BE grants the click advancement as a client would; Carpet's fake player does not on Java.
const clicked = new Set(["interaction", "interaction-cleared", "attack", "attack-cleared", "completed-repeat", "exit"]);
const checkpoint = (id: string): Checkpoint => ({
  id, observe: {scores: ["repr_stage", objective], blocks: [advancementGate, top, gold].map(from => ({from}))},
  ...clicked.has(id) ? {known: {[`scores.${objective}.click`]: "Carpet の偽プレイヤーは player_interacted_with_entity を発火しない。BE は帰属付き入力で発火する (#409/#732)"}} : {},
  // player_interacted_with_entity is optional: Carpet bypasses its trigger (#409 PM decision).
  required: ["scores.repr_stage.stage", ...holders.filter(h => h !== "click").map(h => `scores.${objective}.${h}`), ...[advancementGate, top, gold].map(p => `blocks.${p.join(",")}`)],
});
const bedrockRun = async (bds: BedrockServer, command: string) => {
  const result = await bds.exec(command);
  if (!result.ok) throw new Error(`${command}: ${JSON.stringify(result)}`);
};
const command = (commands: string[], ticks = 4): Section["steps"][number] => ({input: {
  java: async java => { for (const c of commands) await javaAction(java, {run: c}, []); await javaTicks(java, ticks); },
  bedrock: async bds => { for (const c of commands) {const result = await bds.exec(c); if (!result.ok) throw new Error(JSON.stringify(result));} await waitBedrockTicks(bds, ticks); },
}});
const read = (id: string) => ({checkpoint: checkpoint(id)});
const use = (item: string, ticks: number): Section["steps"][number] => ({input: {
  java: async java => {
    await java.exec(`item replace entity ${bot} weapon.mainhand with ${item}`);
    await java.exec(`player ${bot} look at 17 -48 34`);
    await java.exec(`player ${bot} use continuous`); await javaTicks(java, ticks);
    await java.exec(`player ${bot} stop`); await javaTicks(java, 4);
    if (["minecraft:carrot", "minecraft:apple"].includes(item)) {
      const state = (await observeJavaPlayers(java, [bot]))[bot]!;
      if (state.inventory[item]) throw new Error(`${item} was not consumed`);
    }
  },
  // The GameTest player uses the held item like a client; the runtime sees itemStartUse / itemCompleteUse (#413).
  bedrock: async bds => {
    await bedrockRun(bds, `replaceitem entity ${bot} slot.weapon.mainhand 0 ${item}`);
    await simulatedInput(bds, {op: "use", name: bot}); await waitBedrockTicks(bds, ticks);
    await simulatedInput(bds, {op: "stop", name: bot}); await waitBedrockTicks(bds, 4);
  },
}});
const click = (attack = false, other = false): Section["steps"][number] => ({input: {
  java: async java => {
    await java.moveFakePlayer(bot, other ? [19.5, -57, 34.5] : [14.5, -57, 34.5]);
    await java.exec(`player ${bot} look at ${other ? 19.5 : 14.5} -56 36.5`);
    await java.exec(`player ${bot} ${attack ? "attack" : "use"} once`); await javaTicks(java, 4);
  },
  // The converted interaction (#491) receives the GameTest player's entity use / attack. GameTest's right-click
  // does not fire playerInteractWithEntity (#490), so the attributed click is injected into the runtime's
  // event boundary as decided in #409; the normal client's delivery is checked in #421.
  bedrock: async bds => {
    const x = other ? 19.5 : 14.5, tag = other ? "repr_adv_control" : "repr_adv_target";
    await bedrockRun(bds, `tp ${bot} ${x} -57 34.5 facing ${x} -56 36.5`);
    const accepted = await simulatedInput(bds, {op: attack ? "attack" : "interact", name: bot, tag});
    if (accepted !== true) throw new Error(`GameTest ${attack ? "attack" : "interact"} on ${tag} was not accepted`);
    if (!attack) await probe(bds, "interact", {name: bot, tag});
    await waitBedrockTicks(bds, 4);
  },
}});
// The third button makes the station player hungry, so a client can eat the apple without an external command (#806).
const buttons = ["Grant flag", "Revoke flag", "Hunger"].map((label, i) => ({pos: [13 + i * 3, -57, 31] as Vec3, facing: "up" as const, label}));
const station = "@a[x=12,y=-57,z=30,dx=10,dy=3,dz=20]";
const buttonCommands = [
  `as ${station} at @s run function ${fn}/grant`, `as ${station} at @s run function ${fn}/revoke`,
  `as ${station} run effect give @s minecraft:hunger 2 255 true`,
];
const press = (i: number) => ({button: buttons[i]!, ticks: 4});
// Hunger 255 empties the food bar within 2 s; wait for it before eating.
const starve = [press(2), {ticks: 41}];
export const advancementSection: Section = {
  id: "advancements", bounds: {from: [12, -59, 30], to: [22, -55, 50]},
  setup: [
    "fill 12 -58 30 22 -58 50 minecraft:smooth_stone", "fill 12 -57 30 22 -56 30 minecraft:polished_andesite",
    `setblock ${advancementGate.join(" ")} minecraft:iron_block`, `setblock ${gold.join(" ")} minecraft:light_gray_wool`,
    'summon interaction 14.5 -57 36.5 {Tags:["repr_adv_target"],width:2.5f,height:1.5f,response:1b}',
    'summon interaction 19.5 -57 36.5 {Tags:["repr_adv_control"],width:2.5f,height:1.5f,response:1b}',
    'setblock 20 -58 40 minecraft:emerald_block',
    'setblock 14 -57 32 minecraft:oak_sign{front_text:{messages:[{text:"1. Grant"},{text:"2. Revoke"},{text:"3. Grant again"},{text:"Hunger: right"}]}}',
    'setblock 17 -57 32 minecraft:oak_sign{front_text:{messages:[{text:"Emerald, bow,"},{text:"apple when hungry"},{text:"Stand on green"},{text:"Use and hit left pad"}]}}',
    'setblock 14 -58 36 minecraft:lime_wool', 'setblock 19 -58 36 minecraft:red_wool',
    'setblock 17 -57 33 minecraft:barrel{Items:[{Slot:0b,id:"minecraft:emerald",count:1},{Slot:1b,id:"minecraft:bow",count:1},{Slot:2b,id:"minecraft:arrow",count:4},{Slot:3b,id:"minecraft:apple",count:4}]}',
  ],
  datapack: {functions, advancements, functionTags: {"minecraft:tick": {values: [`${fn}/tick`]}}},
  commandBlocks: buttons.map((b, i) => ({pos: [b.pos[0], -58, b.pos[2]] as Vec3, kind: "impulse", facing: "up", alwaysActive: false,
    command: `execute if score stage repr_stage matches 5 ${buttonCommands[i]}`})),
  buttons, start: checkpoint("initial"),
  steps: [
    command([`tp ${bot} 17 -57 34`, `gamemode survival ${bot}`]),
    press(0), read("granted"), press(0), read("grant-repeat"), press(1), read("revoked"), press(0), read("regranted"),
    command([`give ${bot} minecraft:stone`]), read("wrong-inventory"),
    use("minecraft:stick", 5), read("wrong-use"), ...starve, use("minecraft:carrot", 40), read("wrong-consume"),
    command([`tp ${bot} 21.5 -57 40.5`], 24), read("outside-location"),
    click(false, true), click(true, true), read("wrong-target"),
    command([`give ${bot} minecraft:emerald`]), read("inventory"),
    command([`give ${bot} minecraft:arrow`]), use("minecraft:bow", 5), read("using"),
    command([`tp ${bot} 20 -57 40`], 24), read("location"),
    ...starve, use("minecraft:apple", 40), read("consume"),
    click(), read("interaction"), {ticks: 8}, read("interaction-cleared"), click(true), read("attack"),
    {ticks: 8}, read("attack-cleared"), press(0), read("completed-repeat"),
  ], finish: checkpoint("exit"),
};
const setup = [`scoreboard objectives add ${objective} dummy`, ...holders.map(h => set(h, 0))];
export const advancementMap: RepresentativeMap = {
  carpet: true, players: [bot], spawn: [17, -57, 34],
  setup: ["scoreboard objectives add repr_stage dummy", "scoreboard players set stage repr_stage 5", ...setup], sections: [advancementSection],
};
export const representativeMap: RepresentativeMap = {
  ...previousMap, players: [...previousMap.players ?? [], bot], setup: [...previousMap.setup, ...setup, "fill 17 -58 49 38 -58 50 minecraft:smooth_stone"],
  sections: [...previousMap.sections, advancementSection],
};
