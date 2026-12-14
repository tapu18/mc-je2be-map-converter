import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer } from "@je2be/bridge";
import { SCRIPT_API_VERSION } from "../../packages/converter/src/bedrock-target.ts";
import { createDataPack, waitBedrockTicks } from "../../packages/bridge/src/poc-kit.ts";
import { createSimulatedPlayerPack, spawnSimulatedPlayers } from "../../packages/bridge/src/simulated-player.ts";

const recipes = [
  {
    id: "plain",
    kind: "shapeless",
    input: { ingredients: [{ item: "minecraft:amethyst_shard" }] },
    result: { item: "minecraft:golden_shovel", count: 1 },
  },
  {
    id: "inline",
    kind: "shaped",
    input: { pattern: ["AB"], key: { A: { item: "minecraft:amethyst_shard" }, B: { item: "minecraft:flint" } } },
    result: {
      item: "minecraft:golden_shovel",
      count: 1,
      components: {
        "minecraft:can_place_on": { blocks: ["minecraft:stone"] },
        "minecraft:can_destroy": { blocks: ["minecraft:obsidian"] },
        "minecraft:item_name": "Probe tool",
        "minecraft:custom_data": { probe: true },
      },
      name: "Probe tool",
    },
  },
  {
    id: "custom",
    kind: "shapeless",
    input: { ingredients: [{ item: "minecraft:amethyst_shard" }, { item: "minecraft:brick" }] },
    result: { item: "je2be:probe_food", count: 2 },
  },
];

function writeRecipes(pack: string): void {
  mkdirSync(join(pack, "recipes"));
  for (const { id, kind, input, result } of recipes) {
    writeFileSync(join(pack, "recipes", id + ".json"), JSON.stringify({
      format_version: "1.21.0",
      ["minecraft:recipe_" + kind]: {
        description: { identifier: "je2be:" + id },
        tags: ["crafting_table"],
        unlock: [{ item: "minecraft:bedrock" }],
        ...input,
        result,
      },
    }));
  }
  mkdirSync(join(pack, "items"));
  writeFileSync(join(pack, "items/probe_food.json"), JSON.stringify({
    format_version: "1.21.0",
    "minecraft:item": {
      description: { identifier: "je2be:probe_food" },
      components: {
        "minecraft:display_name": { value: "Probe food" },
        "minecraft:food": { nutrition: 4, saturation_modifier: 0.3 },
        "minecraft:use_modifiers": { use_duration: 1.6, movement_modifier: 0.35 },
      },
    },
  }));
}

function addInspector(pack: string): void {
  const path = join(pack, "manifest.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  manifest.modules.push({ type: "script", language: "javascript", entry: "scripts/main.js", uuid: randomUUID(), version: [0, 1, 0] });
  manifest.dependencies = [{ module_name: "@minecraft/server", version: SCRIPT_API_VERSION }];
  mkdirSync(join(pack, "scripts"));
  writeFileSync(path, JSON.stringify(manifest));
  writeFileSync(join(pack, "scripts/main.js"), `
import { system, world } from "@minecraft/server";
system.afterEvents.scriptEventReceive.subscribe(({ id, message }) => {
  if (id !== "je2be:craft_probe") return;
  const dim = world.getDimension("overworld");
  const chest = dim.getBlock({ x: Number(message), y: -59, z: 9 });
  const item = chest.getComponent("minecraft:inventory").container.getItem(0);
  console.log("CRAFT_PROBE " + message + " " + JSON.stringify(item ? {
    id: item.typeId,
    amount: item.amount,
    name: item.nameTag ?? null,
    place: item.getCanPlaceOn(),
    destroy: item.getCanDestroy(),
    data: item.getDynamicPropertyIds(),
    food: !!item.getComponent("minecraft:food"),
  } : null));
});
`);
}

async function run(bds: BedrockServer, command: string): Promise<number> {
  const response = await bds.exec(command);
  if (!response.ok || !response.result) throw Error(command + ": " + response.error);
  return response.result.successCount;
}

it("reads the actual crafter outputs with the stable Script API", async () => {
  const pack = createDataPack();
  let bds: BedrockServer | undefined;
  try {
    writeRecipes(pack);
    addInspector(pack);
    const server = bds = await BedrockServer.start({ behaviorPacks: [pack], betaApis: false });
    expect(await run(server, "gamerule doLimitedCrafting true")).toBe(1);
    const inspect = async (x: number) => {
      const marker = `CRAFT_PROBE ${x} `;
      server.console(`scriptevent je2be:craft_probe ${x}`);
      const line = await server.waitForLog(l => l.includes(marker), 5_000, marker);
      return JSON.parse(line.slice(line.indexOf(marker) + marker.length)) as unknown;
    };
    const craft = async (x: number, ingredients: (string | null)[]) => {
      expect(await run(server, `setblock ${x} -59 8 crafter ["orientation"="south_up"]`)).toBe(1);
      expect(await run(server, `setblock ${x} -59 9 chest`)).toBe(1);
      for (const [slot, id] of ingredients.entries()) {
        if (id) expect(await run(server, `replaceitem block ${x} -59 8 slot.container ${slot} ${id} 1`)).toBe(1);
      }
      expect(await run(server, `setblock ${x} -58 8 redstone_block`)).toBe(1);
      await waitBedrockTicks(server, 8);
      return inspect(x);
    };
    const shovel = { id: "minecraft:golden_shovel", amount: 1, name: null, place: [], destroy: [], data: [], food: false };
    expect(await craft(8, ["amethyst_shard"])).toEqual(shovel);
    expect(await craft(12, ["amethyst_shard", "flint"])).toEqual(shovel);
    expect(await craft(16, ["brick", "amethyst_shard"])).toEqual({
      ...shovel, id: "je2be:probe_food", amount: 2, food: true,
    });
    expect(await craft(20, ["amethyst_shard", null, "flint"])).toBeNull();
    // Verify the inspector can see the two restrictions on the same vanilla item.
    await run(server, "setblock 24 -59 9 chest");
    await run(server, 'replaceitem block 24 -59 9 slot.container 0 golden_shovel 1 0 {"minecraft:can_place_on":{"blocks":["obsidian"]},"minecraft:can_destroy":{"blocks":["obsidian"]}}');
    expect(await inspect(24)).toEqual({
      ...shovel, place: ["obsidian"], destroy: ["obsidian"],
    });
  } finally {
    await bds?.stop();
    rmSync(pack, { recursive: true, force: true });
  }
}, 120_000);

it("changes each player's custom-recipe unlock state with doLimitedCrafting enabled", async () => {
  const players = ["P1", "P2"];
  const pack = createSimulatedPlayerPack(players);
  let bds: BedrockServer | undefined;
  try {
    writeRecipes(pack);
    bds = await BedrockServer.start({ behaviorPacks: [pack], betaApis: true });
    await spawnSimulatedPlayers(bds, players);
    expect(await run(bds, "gamerule doLimitedCrafting true")).toBe(1);
    expect(await run(bds, "gamerule recipesUnlock false")).toBe(1);
    expect(await run(bds, "give @a amethyst_shard")).toBe(2);
    expect(await run(bds, "give @a flint")).toBe(2);
    expect(await run(bds, "give @a brick")).toBe(2);
    for (const { id } of recipes) {
      const recipe = "je2be:" + id;
      expect(await run(bds, "recipe take @a " + recipe)).toBe(0);
      expect(await run(bds, "recipe give P1 " + recipe)).toBe(1);
      expect(await run(bds, "recipe give @a " + recipe)).toBe(1);
      expect(await run(bds, "recipe give @a " + recipe)).toBe(0);
      expect(await run(bds, "recipe take @a " + recipe)).toBe(2);
      expect(await run(bds, "recipe take @a " + recipe)).toBe(0);
    }
    expect(await run(bds, "recipe give @a je2be:missing")).toBe(0);
  } finally {
    await bds?.stop();
    rmSync(pack, { recursive: true, force: true });
  }
}, 120_000);
