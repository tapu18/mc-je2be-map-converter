import { readFileSync, writeFileSync } from "node:fs";
import { JavaServer } from "@je2be/bridge";
import { expect, it } from "vitest";
import { loadScenarioDatapack, startScenarioJava } from "../../packages/bridge/src/scenario/datapack.ts";
import { javaTicks } from "../../packages/bridge/src/scenario/run.ts";
import type { ScenarioDatapack } from "../../packages/bridge/src/scenario/types.ts";

const bot = "TriggerProbe";
const objective = "probe";
const position = "minecraft:location";
const player = (predicate: object) => ({ type: "minecraft:entity_properties", entity: "this", predicate });
const entity = (type: string) => player({ "minecraft:entity_type": type });
const definitions = {
  manual: ["impossible", {}],
  tick: ["tick", {}],
  inventory: ["inventory_changed", { items: [{ items: "minecraft:emerald" }] }],
  pulse: ["inventory_changed", { items: [{ items: "minecraft:diamond" }] }],
  location: ["location", { player: player({ [position]: { position: { x: { min: 12, max: 13 } } } }) }],
  using: ["using_item", { item: { items: "minecraft:bow" } }],
  consume: ["consume_item", { item: { items: "minecraft:apple" } }],
  interact: ["player_interacted_with_entity", { entity: entity("minecraft:interaction") }],
  hurt: ["player_hurt_entity", { entity: entity("minecraft:cow") }],
} as const;

function datapack(actions: Record<string, string[]>): ScenarioDatapack {
  const functions: ScenarioDatapack["functions"] = {
    "probe:tick": [
      `execute store result score #tick ${objective} run time query gametime`,
      `advancement revoke @a only probe:using`,
      `advancement revoke @a only probe:tick`,
      `advancement revoke @a only probe:location`,
    ],
  };
  for (const [name, lines] of Object.entries(actions)) {
    functions[`probe:action_${name}`] = [
      `execute store result score #action ${objective} run time query gametime`, ...lines,
    ];
  }
  const advancements: NonNullable<ScenarioDatapack["advancements"]> = {};
  for (const [index, [name, [trigger, conditions]]] of Object.entries(definitions).entries()) {
    advancements[`probe:${name}`] = {
      criteria: { test: { trigger: `minecraft:${trigger}`, conditions } },
      rewards: { function: `probe:reward_${name}` },
    };
    functions[`probe:reward_${name}`] = [
      `execute if score #criterion ${objective} matches ${index} run function probe:record`,
    ];
  }
  functions["probe:record"] = [
    `scoreboard players add #count ${objective} 1`,
    `execute store result score #last ${objective} run time query gametime`,
    `execute if score #count ${objective} matches 1 run scoreboard players operation #first ${objective} = #last ${objective}`,
    `scoreboard players operation #phase ${objective} = #last ${objective}`,
    `scoreboard players operation #phase ${objective} -= #tick ${objective}`,
  ];
  return { functions, advancements, functionTags: { "minecraft:tick": { values: ["probe:tick"] } } };
}

const actions = {
  tick: [],
  idle: [],
  manual: [`advancement grant ${bot} only probe:manual`, `advancement grant ${bot} only probe:manual`],
  inventory: [`item replace entity ${bot} hotbar.3 with emerald 2`],
  pulse: [`item replace entity ${bot} hotbar.3 with diamond`, `item replace entity ${bot} hotbar.3 with emerald 2`],
  location: [`tp ${bot} 12.5 80 8.5`],
  location_pulse: [`tp ${bot} 12.5 80 8.5`, `tp ${bot} 8.5 80 8.5`],
  stick: [`player ${bot} use continuous`],
  bow: [`player ${bot} use continuous`],
  food: [`player ${bot} use continuous`],
  interact: [`player ${bot} use once`],
  hurt: [`player ${bot} attack once`],
  attributed: [`damage @e[type=cow,tag=probe,limit=1] 3 minecraft:player_attack by ${bot}`],
  unattributed: [`damage @e[type=cow,tag=probe,limit=1] 1`],
};

it("measures Java reward ticks, including repeated use and the location cadence", async () => {
  const pack = datapack(actions);
  const java = await startScenarioJava(pack, undefined, JavaServer.startCarpet);
  try {
    const run = (command: string) => java.exec(command);
    const score = async (name: string) => {
      const reply = await run(`scoreboard players get #${name} ${objective}`);
      const value = / has (-?\d+) /.exec(reply)?.[1];
      if (value === undefined) throw new Error(reply);
      return Number(value);
    };
    async function trial(name: keyof typeof actions, criterion: keyof typeof definitions, ticks: number) {
      for (const holder of ["count", "first", "last", "phase"]) await run(`scoreboard players set #${holder} ${objective} 0`);
      await run(`scoreboard players set #criterion ${objective} ${Object.keys(definitions).indexOf(criterion)}`);
      await run(`advancement revoke ${bot} only probe:${criterion}`);
      await run(`function probe:action_${name}`);
      await javaTicks(java, ticks);
      if (["stick", "bow", "food"].includes(name)) await run(`player ${bot} stop`);
      const count = await score("count");
      const action = await score("action");
      return count ? { count, first: await score("first") - action, last: await score("last") - action, phase: await score("phase") } : { count };
    }
    await run("tick freeze");
    await run("fill 5 79 5 16 79 16 stone");
    await run("scoreboard objectives add probe dummy");
    await java.spawnFakePlayer(bot, [8.5, 80, 8.5]);
    await run(`gamemode survival ${bot}`);
    await loadScenarioDatapack(java, pack, []);
    await javaTicks(java, 3);
    const actual: Record<string, unknown> = {};
    actual.idle = await trial("idle", "manual", 4);
    actual.tick = await trial("tick", "tick", 4);
    actual.manual = await trial("manual", "manual", 4);
    actual.inventory = await trial("inventory", "inventory", 4);
    actual.pulse = await trial("pulse", "pulse", 4);
    actual.location_pulse = await trial("location_pulse", "location", 24);
    const location = await trial("location", "location", 45);
    expect(location.first).toBeGreaterThanOrEqual(1);
    expect(location.first).toBeLessThanOrEqual(20);
    expect(location.count).toBeGreaterThanOrEqual(2);
    expect(location.last! - location.first!).toBe(20 * (location.count - 1));
    expect(location.phase).toBe(1);
    // The first location check is aligned to the world, so its offset is not a fixture invariant.
    actual.location = { interval: (location.last! - location.first!) / (location.count - 1), phase: location.phase };
    await run(`tp ${bot} 8.5 80 8.5`);
    await run(`item replace entity ${bot} weapon.mainhand with stick`);
    actual.stick = await trial("stick", "using", 6);
    await run(`item replace entity ${bot} weapon.mainhand with bow`);
    await run(`item replace entity ${bot} hotbar.1 with arrow 8`);
    await run(`player ${bot} look at 8.5 88 8.5`);
    actual.bow = await trial("bow", "using", 6);
    await run(`effect give ${bot} hunger 3 255 true`);
    await javaTicks(java, 40);
    await run(`item replace entity ${bot} weapon.mainhand with apple 2`);
    actual.food = await trial("food", "consume", 40);
    expect(await run(`clear ${bot} apple 0`)).toContain("1 matching item");
    await run("summon interaction 8.5 80 10.5 {Tags:[\"probe\"],width:1.0f,height:1.5f}");
    await run(`player ${bot} look at 8.5 81 10.5`);
    actual.interact = await trial("interact", "interact", 4);
    expect(await run("data get entity @e[type=interaction,tag=probe,limit=1] interaction.timestamp")).toMatch(/: \d+L/);
    await run("kill @e[type=interaction,tag=probe]");
    await run("summon cow 8.5 80 10.5 {Tags:[\"probe\"],NoAI:1b}");
    await run(`item replace entity ${bot} weapon.mainhand with wooden_sword`);
    actual.unattributed = await trial("unattributed", "hurt", 15);
    await run(`tp ${bot} 8.5 80 8.5`);
    await run(`execute as @e[type=cow,tag=probe,limit=1] at @s positioned ~ ~1 ~ run player ${bot} look at ~ ~ ~`);
    actual.hurt = await trial("hurt", "hurt", 15);
    const health = await run("data get entity @e[type=cow,tag=probe,limit=1] Health");
    actual.attributed = await trial("attributed", "hurt", 4);
    expect(health).toMatch(/: 5\.0f$/);
    expect(await run("data get entity @e[type=cow,tag=probe,limit=1] Health")).toMatch(/: 2\.0f$/);
    const results = new URL("./results-java.json", import.meta.url);
    if (process.env.JE2BE_RECORD === "1") writeFileSync(results, JSON.stringify(actual, null, 2) + "\n");
    expect(actual).toEqual(JSON.parse(readFileSync(results, "utf8")));
  } finally {
    await java.stop();
  }
});
