import type { ScenarioDatapack } from "../types.ts";
import { signLines } from "./sign-click.ts";

// Shared input of the Java and BDS comparison of event rewards inside one tick (#1134).
// Every step appends its name to one storage list, so any change of order changes the result. Steps that read also
// append what they see of the reward's score, storage and tag.
export const orderBot = "OrderProbe";
export const orderSign = [7, 80, 5] as const;
export const orderBlock = [2, 80, 12] as const;
/** The player stands south of the sign. */
export const orderPlayer = [7.5, 80, 8.5] as const;

const log = (name: string) => `data modify storage probe:trace events append value "${name}"`;
const observe = (name: string) => [
  `execute if score #reward t matches 1.. run ${log(`${name}+score`)}`,
  `execute if data storage probe:state reward run ${log(`${name}+storage`)}`,
  `execute if entity @a[tag=rewarded] run ${log(`${name}+tag`)}`,
];
/** Opens the recorded window: the tick tag records the next ticks. */
const open = (body: string[]) => ["scoreboard players set #left t 3", "schedule function probe:sched 1t", log("before"), ...body, log("after"), ...observe("after")];
const attack = (amount: number, type = "cow") => `damage @e[type=${type},tag=victim,limit=1] ${amount} minecraft:player_attack by @a[limit=1]`;

/** What runs between "before" and "after", started from the tick tag unless `from` says otherwise. */
export const orderTrials: Record<string, {body: string[]; from?: "schedule" | "block" | "sign"; victim?: "cow" | "item"}> = {
  /** No event: the baseline order of the phases. */
  none: {body: []},
  give: {body: ["give @a emerald"]},
  replace: {body: ["item replace entity @a hotbar.3 with emerald"]},
  /** The reward gives the item of another advancement. */
  nested: {body: ["give @a gold_ingot"]},
  /** The reward revokes itself, so each line can grant it again. */
  twice: {body: ["give @a emerald", log("between"), "give @a emerald"]},
  /** The item is gone again before the function ends. */
  pulse: {body: ["give @a emerald", "clear @a emerald"]},
  hurt: {body: [attack(1)], victim: "cow"},
  slay: {body: [attack(100)], victim: "cow"},
  /** The kill has no attacker; the credit comes from the hit before it. */
  kill: {body: [attack(1), log("between"), "kill @e[type=cow,tag=victim]"], victim: "cow"},
  give_schedule: {body: ["give @a emerald"], from: "schedule"},
  give_block: {body: ["give @a emerald"], from: "block"},
  /** The tick trigger fires every tick; the tick tag schedules a function every tick. */
  tick_trigger: {body: []},
  sign: {body: [], from: "sign"},
  /** The click's own function causes a reward. */
  sign_give: {body: ["give @a emerald"], from: "sign"},
  /** Java notices the item only when the player ticks. */
  loot_give: {body: ["loot give @a loot probe:emerald"]},
  loot_replace: {body: ["loot replace entity @a hotbar.3 loot probe:emerald"]},
  /** Without an attacker, the player's own hit. */
  wound: {body: ["damage @a[limit=1] 1 minecraft:cactus"]},
  /** Every slot that matches is an event of its own, but the reward runs once. */
  stacks: {body: ["give @a emerald 130"]},
  /** A dropped item is no kill of the player who hit it. */
  kill_item: {body: [attack(1, "item"), log("between"), "kill @e[type=item,tag=victim]"], victim: "item"},
};
export const orderNames = Object.keys(orderTrials);
const index = (name: string) => orderNames.indexOf(name) + 1;

const functions: Record<string, string[]> = {
  "probe:tick": [
    "execute if score #left t matches 1.. run function probe:ticking",
    ...orderNames.filter(n => !orderTrials[n]!.from).map(n => `execute if score #trial t matches ${index(n)} run function probe:act_${n}`),
    ...orderNames.filter(n => orderTrials[n]!.from === "schedule").map(n => `execute if score #trial t matches ${index(n)} run schedule function probe:act_${n} 1t`),
    "scoreboard players set #trial t 0",
  ],
  "probe:ticking": [log("tick"), ...observe("tick"), "scoreboard players remove #left t 1",
    "execute if score #every t matches 1 if score #left t matches 1.. run schedule function probe:sched 1t"],
  "probe:sched": [log("sched"), ...observe("sched")],
  "probe:late": [log("late")],
};
for (const [name, {body, from}] of Object.entries(orderTrials)) {
  functions[`probe:act_${name}`] = open(body);
  functions[`probe:arm_${name}`] = [
    "scoreboard players set #left t 0", "scoreboard players set #reward t 0",
    `scoreboard players set #every t ${name === "tick_trigger" ? 1 : 0}`,
    `scoreboard players set #trial t ${from === "block" || from === "sign" ? 0 : index(name)}`,
    "data modify storage probe:trace events set value []", "data remove storage probe:state reward", "tag @a remove rewarded",
  ];
}

const rewarded = (name: string, body: string[] = []) => [
  `advancement revoke @s only probe:${name}`,
  `execute if score #left t matches 1.. run function probe:rewarded_${name}`,
  ...body,
];
const steps = (name: string, extra: string[] = []) => [
  log(name), "scoreboard players add #reward t 1", "data modify storage probe:state reward set value 1b", "tag @s add rewarded",
  "schedule function probe:late 1t", ...extra,
];
const cow = {type: "minecraft:entity_properties", entity: "this", predicate: {"minecraft:entity_type": "minecraft:cow"}};
const triggers: Record<string, [trigger: string, conditions: object, extra?: string[]]> = {
  emerald: ["inventory_changed", {items: [{items: "minecraft:emerald"}]}],
  gold: ["inventory_changed", {items: [{items: "minecraft:gold_ingot"}]}, ["give @s emerald", log("gold_end")]],
  hurt: ["player_hurt_entity", {entity: cow}],
  kill: ["player_killed_entity", {entity: cow}],
  kill_item: ["player_killed_entity", {entity: {...cow, predicate: {"minecraft:entity_type": "minecraft:item"}}}],
  wound: ["entity_hurt_player", {}],
  tick: ["tick", {}],
};
const advancements: Record<string, unknown> = {};
for (const [name, [trigger, conditions, extra]] of Object.entries(triggers)) {
  advancements[`probe:${name}`] = {criteria: {test: {trigger: `minecraft:${trigger}`, conditions}}, rewards: {function: `probe:reward_${name}`}};
  functions[`probe:reward_${name}`] = rewarded(name);
  functions[`probe:rewarded_${name}`] = steps(`reward_${name}`, extra);
}
// The tick trigger also fires in the other trials, where it must not record.
functions["probe:reward_tick"] = ["advancement revoke @s only probe:tick", "execute if score #every t matches 1 if score #left t matches 1.. run function probe:rewarded_tick"];

export const orderDatapack: ScenarioDatapack = {functions, advancements,
  lootTables: {"probe:emerald": {type: "minecraft:generic", pools: [{rolls: 1, entries: [{type: "minecraft:item", name: "minecraft:emerald"}]}]}},
  functionTags: {"minecraft:tick": {values: ["probe:tick"]}}};
export const orderSignCommand = (name: string) =>
  `setblock ${orderSign.join(" ")} oak_sign[rotation=0]{allow_op_features:1b,front_text:{messages:${signLines([{text: "go", click_event: {action: "run_command", command: `/function probe:act_${name}`}}])}}}`;
for (const [name, {from}] of Object.entries(orderTrials)) if (from === "sign") functions[`probe:arm_${name}`]!.push(`setblock ${orderSign.join(" ")} air`, orderSignCommand(name));
