// recipe give / take を Java 26.3 と固定版の BDS で同じ順に実行し、結果の値を比べる（#896）。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer } from "./bedrock.ts";
import { JavaServer } from "./java.ts";
import { createSimulatedPlayerPack, spawnSimulatedPlayers } from "./simulated-player.ts";

const players = ["P1", "P2"];
/** Run in this order in both editions: the command and its result (Java's stored result, BE's success count). */
const shared: [command: string, result: number][] = [
  ["recipe give @a je2be:probe", 2],
  ["recipe give @a je2be:probe", 0],
  ["recipe take P1 je2be:probe", 1],
  ["recipe give @a je2be:probe", 1],
  ["recipe take @a je2be:probe", 2],
  ["recipe take @a je2be:probe", 0],
  ["recipe give @a je2be:missing", 0],
  ["recipe give @a minecraft:stick", 2],
  ["recipe give @a minecraft:stick", 0],
  ["recipe take @a minecraft:stick", 2],
  ["recipe give @a[tag=nobody] je2be:probe", 0],
];
const wildcards = ["recipe give @a *", "recipe give @a *", "recipe take @a *", "recipe take @a *"];

it("records Java's results of recipe give and take", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-recipe-"));
  let java: JavaServer | undefined;
  try {
    mkdirSync(join(pack, "data/je2be/recipe"), { recursive: true });
    writeFileSync(join(pack, "pack.mcmeta"), JSON.stringify({ pack: { description: "", min_format: 101, max_format: 999 } }));
    writeFileSync(join(pack, "data/je2be/recipe/probe.json"), JSON.stringify({ type: "minecraft:crafting_shapeless", ingredients: ["minecraft:dirt"], result: { id: "minecraft:diamond" } }));
    java = await JavaServer.startCarpet({ datapacks: [pack] });
    for (const name of players) await java.spawnFakePlayer(name, [8.5, -59, 8.5]);
    await java.exec("scoreboard objectives add result dummy");
    const run = async (command: string) => {
      await java!.exec("scoreboard players set value result -1");
      await java!.exec(`execute store result score value result run ${command}`);
      return Number(/has (-?\d+)/.exec(await java!.exec("scoreboard players get value result"))?.[1]);
    };
    await run("recipe take @a *");
    for (const [command, result] of shared) expect(await run(command), command).toBe(result);
    expect(await run("recipe give @a stick")).toBe(2);
    const results: number[] = [];
    for (const command of wildcards) results.push(await run(command));
    // The counts vary by the recipes the players learned on their own.
    expect(results.map(result => result > 2)).toEqual([true, false, true, false]);
    expect([results[1], results[3]]).toEqual([0, 0]);
  } finally {
    await java?.stop();
    rmSync(pack, { recursive: true, force: true });
  }
}, 120_000);

it("matches Java for a recipe BE knows, and always succeeds for *", async () => {
  const pack = createSimulatedPlayerPack(players);
  let bds: BedrockServer | undefined;
  try {
    mkdirSync(join(pack, "recipes"));
    writeFileSync(join(pack, "recipes/probe.json"), JSON.stringify({
      format_version: "1.20.10",
      "minecraft:recipe_shapeless": {
        description: { identifier: "je2be:probe" }, tags: ["crafting_table"], unlock: [{ item: "minecraft:bedrock" }],
        ingredients: [{ item: "minecraft:dirt" }], result: { item: "minecraft:diamond" },
      },
    }));
    bds = await BedrockServer.start({ behaviorPacks: [pack], betaApis: true });
    await spawnSimulatedPlayers(bds, players);
    const run = async (command: string) => {
      const reply = await bds!.exec(command);
      return reply.ok ? reply.result!.successCount : reply.error;
    };
    await run("recipe take @a *");
    for (const [command, result] of shared) expect(await run(command), command).toBe(result);
    // BE does not add the minecraft namespace.
    expect(await run("recipe give @a stick")).toBe(0);
    for (const command of wildcards) expect(await run(command), command).toBe(2);
    expect(await run("recipe give @a minecraft:brewing/probe")).toMatch(/Syntax error/);
  } finally {
    await bds?.stop();
    rmSync(pack, { recursive: true, force: true });
  }
}, 120_000);
