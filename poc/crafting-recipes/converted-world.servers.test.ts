// 自作の定形・不定形レシピを Java で記録し、変換したワールドの BDS と比べる（#1043）。
// JE2BE_ACCEPTANCE_ARTIFACTS=<ディレクトリ> を付けると、作業台で確かめるための crafting-recipes.mcworld とレポートを残す（#1096、docs/output-validation.md）。
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { collectWarnings, convertWorld, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { MappingLookup, type MappingTables } from "@je2be/core";
import { SCRIPT_API_VERSION } from "../../packages/converter/src/bedrock-target.ts";
import { equalItemTags } from "../../packages/converter/src/recipes.ts";
import { loadVanillaRecipes } from "../../packages/converter/src/vanilla-recipes.ts";
import { createDataPack, waitBedrockTicks, waitForLog } from "../../packages/bridge/src/poc-kit.ts";
import { repoRoot } from "../../packages/bridge/src/paths.ts";
import { renameJavaWorld } from "../../packages/bridge/src/playtest.ts";
import { createSimulatedPlayerPack, spawnSimulatedPlayers } from "../../packages/bridge/src/simulated-player.ts";

const shapeless = (ingredients: unknown[], id: string, count = 1, components?: object) =>
  ({ type: "minecraft:crafting_shapeless", ingredients, result: { id: `minecraft:${id}`, count, ...(components && { components }) } });
const shaped = (pattern: string[], key: Record<string, string>, id: string) => ({ type: "minecraft:crafting_shaped", pattern, key, result: { id: `minecraft:${id}` } });

const converted: Record<string, object> = {
  "demo:mirror": shaped(["AB", "A "], { A: "minecraft:amethyst_shard", B: "minecraft:flint" }, "diamond"),
  "demo:trim": shaped(["   ", " A ", " F "], { A: "minecraft:amethyst_shard", F: "minecraft:feather" }, "emerald"),
  "demo:loose": shapeless(["minecraft:amethyst_shard", "minecraft:amethyst_shard", "minecraft:brick"], "diamond", 3),
  "demo:worn": shapeless(["minecraft:iron_sword", "minecraft:flint"], "diamond"),
  "demo:many": shapeless(["minecraft:flint", "minecraft:feather"], "cobblestone", 64),
  "demo:planks": shapeless(["#minecraft:planks", "minecraft:flint"], "diamond"),
  "demo:banner": shapeless(["minecraft:red_banner", "minecraft:flint"], "red_bed"),
  "demo:arrow": shapeless(["minecraft:arrow", "minecraft:clay_ball"], "stick", 2),
  "demo:dir/sla-sh.x": shapeless(["minecraft:feather"], "diamond"),
  "1a-b.c:3": shapeless(["minecraft:slime_ball", "minecraft:brick"], "diamond"),
};
const unconverted: Record<string, object> = {
  "demo:named": shapeless(["minecraft:clay_ball", "minecraft:brick"], "golden_shovel", 1, { "minecraft:item_name": "Probe", "!minecraft:rarity": {} }),
  "demo:water": shapeless(["minecraft:water_bucket", "minecraft:brick"], "diamond"),
  "demo:choice": shapeless([["minecraft:flint", "minecraft:brick"], "minecraft:bone"], "diamond"),
  "demo:unpack": shapeless(["minecraft:gold_block"], "emerald"),
  "demo:cook": { type: "minecraft:smelting", ingredient: "minecraft:flint", cookingtime: 200, experience: 0, result: { id: "minecraft:diamond" } },
};
/** [items by slot, recipe the grid is for]; `@n` is the damage, `!` marks grids whose recipe has no counterpart in BE. */
const grids: Record<string, (string | null)[]> = {
  mirror: ["amethyst_shard", "flint", null, "amethyst_shard"],
  "mirror, flipped": ["flint", "amethyst_shard", null, null, "amethyst_shard"],
  "mirror, upside down": ["amethyst_shard", null, null, "amethyst_shard", "flint"],
  "mirror, moved": [null, null, null, null, "amethyst_shard", "flint", null, "amethyst_shard"],
  "mirror, incomplete": ["amethyst_shard", "flint"],
  trim: ["amethyst_shard", null, null, "feather"],
  loose: ["brick", null, null, "amethyst_shard", null, null, null, null, "amethyst_shard"],
  "loose, one more": ["brick", "amethyst_shard", "amethyst_shard", "amethyst_shard"],
  worn: ["iron_sword@10", "flint"],
  many: ["flint", "feather"],
  planks: ["crimson_planks", "flint"],
  "planks, log": ["oak_log", "flint"],
  banner: ["red_banner", "flint"],
  "banner, other color": ["blue_banner", "flint"],
  arrow: ["arrow", "clay_ball"],
  slash: ["feather"],
  digit: ["brick", "slime_ball"],
};
const refused: Record<string, (string | null)[]> = {
  named: ["clay_ball", "brick"], water: ["water_bucket", "brick"], choice: ["flint", "bone"],
};

/** Each line stores the result of `recipe` in a score, one line per tick: BE applies an unlock only after the tick. */
const steps: [score: string, command: string][] = [
  ["give", "recipe give @a demo:mirror"], ["again", "recipe give @a demo:mirror"], ["take_one", "recipe take P1 demo:mirror"],
  ["give_rest", "recipe give @a demo:mirror"], ["take", "recipe take @a demo:mirror"], ["take_again", "recipe take @a demo:mirror"],
  ["slash", "recipe give @a demo:dir/sla-sh.x"], ["slash_take", "recipe take @a demo:dir/sla-sh.x"], ["digit", "recipe give @a 1a-b.c:3"], ["missing", "recipe give @a demo:missing"],
];
const scores = [...steps.map(([score]) => score), "macro", "same", "chain"];
const players = ["P1", "P2"];
const at = (index: number) => [2 + (index % 6) * 2, 1 + Math.floor(index / 6) * 3] as const;
const write = (file: string, text: string | object) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, typeof text === "string" ? text : JSON.stringify(text)); };

function writePack(pack: string): void {
  write(join(pack, "pack.mcmeta"), { pack: { description: "", min_format: 101, max_format: 999 } });
  for (const [id, definition] of Object.entries({ ...converted, ...unconverted })) {
    const [namespace, path] = id.split(":");
    write(join(pack, "data", namespace!, "recipe", `${path}.json`), definition);
  }
  const functions: Record<string, string[]> = {
    tick: ["execute if score #step r matches 0.. run function demo:steps"],
    steps: [...steps.map(([score, command], index) => `execute if score #step r matches ${index} store result score ${score} r run ${command}`),
      `execute if score #step r matches ${steps.length} run function demo:macro {id:"trim"}`,
      `execute if score #step r matches ${steps.length} run function demo:same`,
      "scoreboard players add #step r 1",
      `execute if score #step r matches ${steps.length + 3} run function demo:finish`],
    same: ["recipe give @a demo:worn", "recipe take @a demo:worn"],
    // Nothing to take in Java: `take` undid `give`.
    finish: ["execute store result score same r run recipe take @a demo:worn", "scoreboard players set #step r -1", "scoreboard players set #done r 1"],
    macro: ["$execute store result score macro r run recipe give @a demo:$(id)"],
    refused: ["recipe give @a demo:named", "recipe take @a demo:water"],
    // The button chain gives `loose`; giving it again finds nothing to change.
    chain: ["execute store result score chain r run recipe give @a demo:loose"],
  };
  for (const [name, lines] of Object.entries(functions)) write(join(pack, `data/demo/function/${name}.mcfunction`), lines.join("\n") + "\n");
  write(join(pack, "data/minecraft/tags/function/tick.json"), { values: ["demo:tick"] });
}

const mappingsJson = join(paths.servers, "mappings", "mappings.json");
const tables = JSON.parse(readFileSync(mappingsJson, "utf8")) as MappingTables;
const mappings = new MappingLookup(tables);
type Output = { id: string; amount: number } | null;

async function recordJava(java: JavaServer): Promise<{ crafted: Record<string, Output>; results: Record<string, number> }> {
  for (const name of players) await java.spawnFakePlayer(name, [8.5, -59, 8.5]);
  await java.exec("gamerule limited_crafting true");
  await java.exec("forceload add 0 0 15 15");
  for (const [index, grid] of Object.values(grids).entries()) {
    const [x, z] = at(index);
    await java.exec(`setblock ${x} -59 ${z} crafter[orientation=south_up]`);
    await java.exec(`setblock ${x} -59 ${z + 1} chest`);
    for (const [slot, item] of grid.entries()) if (item) await java.exec(`item replace block ${x} -59 ${z} container.${slot} with ${item.replace(/@(\d+)/, "[damage=$1]")}`);
    await java.exec(`setblock ${x} -58 ${z} redstone_block`);
  }
  await java.exec("scoreboard objectives add r dummy");
  await java.exec("setblock 1 -59 14 minecraft:command_block{Command:\"recipe give @a demo:loose\"}");
  await java.exec("setblock 1 -58 14 redstone_block");
  await java.exec("scoreboard players set #step r 0");
  const score = async (name: string) => Number(/has (-?\d+)/.exec(await java.exec(`scoreboard players get ${name} r`))?.[1]);
  await expect.poll(() => score("#done"), { timeout: 20_000 }).toBe(1);
  await java.exec("function demo:chain");
  const results: Record<string, number> = {};
  for (const name of scores) results[name] = await score(name);
  // A crafter works a few ticks after its signal; `digit` has the last one.
  const last = at(Object.keys(grids).length - 1);
  await expect.poll(() => java.exec(`data get block ${last[0]} -59 ${last[1] + 1} Items`), { timeout: 10_000 }).toContain("count");
  const crafted: Record<string, Output> = {};
  for (const [index, name] of Object.keys(grids).entries()) {
    const [x, z] = at(index);
    const data = await java.exec(`data get block ${x} -59 ${z + 1} Items`);
    // The order of the keys is not fixed.
    const id = /id: "([^"]+)"/.exec(data)?.[1], amount = /count: (\d+)/.exec(data)?.[1];
    expect(data, name).toMatch(/has the following block data: \[(?:\{[^{}]*\})?\]$/);
    crafted[name] = id ? { id, amount: Number(amount) } : null;
  }
  // Leave only the command block for the converted world.
  await java.exec("setblock 1 -58 14 air");
  await java.exec("fill 0 -59 0 15 -58 13 air");
  await java.exec("kill @e[type=item]");
  await java.exec("scoreboard players reset *");
  await java.exec("forceload remove all");
  return { crafted, results };
}

/** Reads the chests and the item tags with the stable API. */
function createInspector(): string {
  const pack = createDataPack();
  const manifest = JSON.parse(readFileSync(join(pack, "manifest.json"), "utf8"));
  manifest.modules.push({ type: "script", language: "javascript", entry: "scripts/main.js", uuid: randomUUID(), version: [0, 1, 0] });
  manifest.dependencies = [{ module_name: "@minecraft/server", version: SCRIPT_API_VERSION }];
  write(join(pack, "manifest.json"), manifest);
  write(join(pack, "scripts/main.js"), `
import { ItemStack, system, world } from "@minecraft/server";
const ids = ${JSON.stringify([...new Set(tables.items.map(item => item.bedrockId))])};
system.afterEvents.scriptEventReceive.subscribe(({ id, message }) => {
  if (id === "je2be:craft") {
    const [x, z] = message.split(" ").map(Number);
    const container = world.getDimension("overworld").getBlock({ x, y: -59, z }).getComponent("minecraft:inventory").container;
    const items = Array.from({ length: container.size }, (_, slot) => container.getItem(slot)).filter(Boolean);
    console.log("CRAFTED " + message + " " + JSON.stringify(items.map(item => ({ id: item.typeId, amount: item.amount, key: item.localizationKey }))));
  }
  if (id === "je2be:scores") {
    const objective = world.scoreboard.getObjective(message);
    console.log("SCORES " + message + " " + JSON.stringify(Object.fromEntries(objective.getParticipants().map(one => [one.displayName, objective.getScore(one)]))));
  }
  if (id === "je2be:tag") console.log("TAGGED " + message + " " + JSON.stringify(ids.filter(one => new ItemStack(one).hasTag("minecraft:" + message))));
});
`);
  return pack;
}

it("crafts and unlocks converted recipes as Java does, and drops the others with a warning", async () => {
  await setupJavaGrammar(javaGrammarSources().find(source => source.version === "26.3")!);
  const work = mkdtempSync(join(tmpdir(), "je2be-recipes-"));
  const pack = join(work, "recipes"), simulated = createSimulatedPlayerPack(players, true), inspector = createInspector();
  let java: JavaServer | undefined, bds: BedrockServer | undefined;
  try {
    writePack(pack);
    java = await JavaServer.startCarpet({ datapacks: [pack], enableCommandBlock: true });
    const expected = await recordJava(java);
    // The result of each case, so a grid that never crafts cannot pass by being empty in both editions.
    expect(Object.entries(expected.crafted).filter(([, item]) => !item).map(([name]) => name)).toEqual(["mirror, upside down", "mirror, incomplete", "loose, one more", "planks, log", "banner, other color"]);
    expect(expected.results).toEqual({ give: 2, again: 0, take_one: 1, give_rest: 1, take: 2, take_again: 0, slash: 2, slash_take: 2, digit: 2, missing: 0, macro: 2, same: 0, chain: 0 });
    await java.dump({});
    await java.stop();

    const out = join(work, "bedrock");
    const { chunker } = JSON.parse(readFileSync(new URL("../../tools/servers.json", import.meta.url), "utf8")) as { chunker: { version: string } };
    cpSync(java.worldDirectory, join(work, "java"), { recursive: true });
    const report = convertWorld(join(work, "java"), out, {
      java: paths.java, chunkerJar: join(paths.servers, "tools", `chunker-cli-${chunker.version}.jar`),
      rewrite: { commandsJson: paths.commandsReport, blocksJson: paths.blocksReport, mappingsJson },
    });
    expect(report.datapacks.recipes).toEqual({ converted: Object.keys(converted).sort(), unsupported: Object.keys(unconverted).length });
    const warned = collectWarnings(report).filter(warning => warning.code.includes("RECIPE"));
    expect(warned.filter(warning => warning.code === "DP_RECIPE_UNSUPPORTED").map(({ severity, detail }) => [severity, detail?.split(": ")[0]]).sort())
      .toEqual(Object.keys(unconverted).sort().map(id => ["action", id]));
    expect(warned.filter(warning => warning.code === "DP_RECIPE_UNCONVERTED").map(({ severity, what }) => [severity, what])).toEqual(expect.arrayContaining([
      ["action", "recipe give @a demo:named"], ["action", "recipe take @a demo:water"]]));

    bds = await BedrockServer.start({ world: out, worldSettings: "preserve", behaviorPacks: [simulated, inspector], betaApis: true });
    const server = bds;
    await spawnSimulatedPlayers(server, players, true);
    const run = async (command: string) => {
      const reply = await server.exec(command);
      if (!reply.ok) throw Error(`${command}: ${reply.error}`);
      return reply.result!.successCount;
    };
    const ask = async (event: string, message: string, mark: string) => {
      const from = server.log.length;
      server.console(`scriptevent je2be:${event} ${message}`);
      const line = await waitForLog(server.log, one => one.includes(`${mark} ${message} `), 10_000, from);
      return JSON.parse(line.slice(line.indexOf(`${mark} ${message} `) + mark.length + message.length + 2)) as unknown;
    };
    expect(server.log.filter(line => /\[(Recipes|Item)\]/.test(line))).toEqual([]);
    // Commands refuse an item whose category `none` took effect. One that BE lists in the creative inventory is accepted (#1601).
    expect((await server.exec("clear @a je2be:recipe_lock")).error).toContain('Unexpected "je2be:recipe_lock"');

    // The converted world keeps Java's limited_crafting; the crafter ignores it in both editions.
    const all = Object.entries({ ...grids, ...refused });
    for (const [index, [, grid]] of all.entries()) {
      const [x, z] = at(index);
      expect(await run(`setblock ${x} -59 ${z} crafter ["orientation"="south_up"]`)).toBe(1);
      expect(await run(`setblock ${x} -59 ${z + 1} chest`)).toBe(1);
      for (const [slot, item] of grid.entries()) if (item) {
        const [id, damage] = item.split("@");
        const mapped = mappings.commandItem(`minecraft:${id}`)!;
        expect(await run(`replaceitem block ${x} -59 ${z} slot.container ${slot} ${mapped.bedrockId} 1 ${damage ?? mapped.data ?? 0}`)).toBe(1);
      }
      expect(await run(`setblock ${x} -58 ${z} redstone_block`)).toBe(1);
    }
    await waitBedrockTicks(server, 20);
    for (const [index, [name]] of all.entries()) {
      const items = await ask("craft", `${at(index)[0]} ${at(index)[1] + 1}`, "CRAFTED") as { id: string; amount: number; key: string }[];
      const java = name in refused ? null : expected.crafted[name]!;
      expect(items.map(({ id, amount }) => ({ id, amount })), name).toEqual(java ? [{ id: mappings.commandItem(java.id)!.bedrockId, amount: java.amount }] : []);
      if (name === "banner") expect(items[0]!.key).toContain("red");
    }

    expect(await run("setblock 1 -58 14 redstone_block")).toBe(1);
    await waitBedrockTicks(server, 5);
    await run("scoreboard players set #step r 0");
    const read = () => ask("scores", "r", "SCORES") as Promise<Record<string, number>>;
    await expect.poll(async () => (await read())["#done"], { timeout: 20_000 }).toBe(1);
    const { chain: _chain, ...results } = expected.results;
    // In one tick, BE's `take` still sees the state before `give`, so the recipe stays unlocked.
    expect(await read()).toEqual({ ...results, same: 2, "#step": -1, "#done": 1 });
    // The command block already gave `loose` to both players.
    expect(await run("recipe give @a demo:loose")).toBe(0);
    expect(await run("recipe take @a demo:loose")).toBe(2);

    // The tags the converter passes through have the same members in both editions.
    const vanilla = loadVanillaRecipes()!;
    const members = (name: string): string[] => vanilla.itemTags.get(name)!.flatMap(id => id.startsWith("#") ? members(id.slice("#minecraft:".length)) : [mappings.commandItem(id)!.bedrockId]);
    for (const tag of equalItemTags) expect(new Set(await ask("tag", tag, "TAGGED") as string[]), tag).toEqual(new Set(members(tag)));

    const artifacts = process.env.JE2BE_ACCEPTANCE_ARTIFACTS;
    if (artifacts) {
      // The same Java world, named for the client's world list, through the CLI the owner's other worlds use.
      const named = join(work, "java-named");
      cpSync(join(work, "java"), named, { recursive: true });
      renameJavaWorld(named, "je2be crafting recipes");
      mkdirSync(artifacts, { recursive: true });
      execFileSync(process.execPath, [join(repoRoot, "packages/converter/src/cli.ts"), "convert", named,
        "--out", join(artifacts, "crafting-recipes.mcworld")], { timeout: 600_000, stdio: ["ignore", "ignore", "inherit"] });
    }
  } finally {
    await java?.stop();
    await bds?.stop();
    for (const dir of [work, simulated, inspector]) rmSync(dir, { recursive: true, force: true });
  }
}, process.env.JE2BE_ACCEPTANCE_ARTIFACTS ? 600_000 : 280_000);
