import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { fixedJavaVersion, setupJavaGrammar, javaGrammarSources } from "@je2be/converter";
import { readSnbtCompound, StringReader, writeNbt } from "@je2be/core";
import type { JavaServer } from "./java.ts";
import { startScenarioJava, type ScenarioJavaVersion } from "./scenario/datapack.ts";

/**
 * Whether Java loads a data pack file whose name is only the extension, as the ID `e:` (#1637).
 * Functions and function tags are in scenarios/datapack/empty-path.json.
 */
const recordPath = join(import.meta.dirname, "empty-path.java.json");

function resources(legacy: boolean): Record<string, unknown> {
  const s = legacy ? "s" : "";
  return {
    [`predicate${s}`]: { [legacy ? "condition" : "type"]: "minecraft:random_chance", chance: 1 },
    [`loot_table${s}`]: { type: "minecraft:generic", pools: [{ rolls: 1, entries: [{ type: "minecraft:item", name: "minecraft:stone" }] }] },
    [`advancement${s}`]: { criteria: { c: { trigger: "minecraft:impossible" } } },
    [`recipe${s}`]: { type: "minecraft:crafting_shapeless", ingredients: [legacy ? { item: "minecraft:dirt" } : "minecraft:dirt"], result: { id: "minecraft:stone" } },
    [`tags/entity_type${s}`]: { values: ["minecraft:marker"] },
    [`tags/block${s}`]: { values: ["minecraft:gold_block"] },
    [`tags/item${s}`]: { values: ["minecraft:apple"] },
  };
}

const TEMPLATE = '{DataVersion:3837,size:[1,1,1],palette:[{Name:"minecraft:iron_block"}],blocks:[{state:0,pos:[0,0,0]}],entities:[]}';

async function reload(java: JavaServer) {
  const from = java.log.length;
  await java.exec("reload");
  const count = (kind: string) => java.log.slice(from).map((line) => new RegExp(`Loaded (\\d+) ${kind}`).exec(line)?.[1]).find(Boolean);
  const deadline = Date.now() + 30_000;
  // Java 26.3 does not log the number of recipes; `recipe give` in scenarios/datapack/empty-path-resources.json covers it.
  while (!count("advancements")) {
    if (Date.now() >= deadline) throw new Error(`reload did not finish:\n${java.log.slice(from).join("\n")}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  // The counts are logged before the new resources replace the old ones.
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  return {
    recipes: Number(count("recipes") ?? NaN), advancements: Number(count("advancements")),
    errors: java.log.slice(from).filter((line) => /\/ERROR\]|Couldn't|Failed to/.test(line)),
  };
}

async function measure(version: ScenarioJavaVersion | undefined) {
  const legacy = version?.functionDirectory === "functions";
  const java = await startScenarioJava({ functions: {} }, version);
  try {
    const before = await reload(java);
    const root = join(java.worldDirectory, "datapacks", "je2be-scenario", "data", "e");
    const write = (path: string, body: string | Uint8Array) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); };
    for (const [directory, value] of Object.entries(resources(legacy))) write(join(root, directory, ".json"), JSON.stringify(value));
    write(join(root, legacy ? "structures" : "structure", ".nbt"), gzipSync(writeNbt({ name: "", tag: readSnbtCompound(new StringReader(TEMPLATE)) }, "java")));
    const after = await reload(java);

    await java.exec("scoreboard objectives add t dummy");
    for (const command of ["setblock 8 -60 8 gold_block", "setblock 10 -60 8 chest", "item replace block 10 -60 8 container.0 with apple", "summon marker 8 -59 8"]) await java.exec(command);
    const score = async (command: string) => {
      await java.exec("scoreboard players set #v t -1");
      await java.exec(`execute store result score #v t run ${command}`);
      return Number(/ has (-?\d+) \[/.exec(await java.exec("scoreboard players get #v t"))![1]);
    };
    return {
      errors: [...before.errors, ...after.errors],
      ...(Number.isNaN(after.recipes) ? {} : { recipesAdded: after.recipes - before.recipes }),
      advancementsAdded: after.advancements - before.advancements,
      predicate: await score("execute if predicate e:"),
      lootTable: await score("loot spawn 8 -58 8 loot e:"),
      entityTypeTag: await score("execute if entity @e[type=#e:]"),
      blockTag: await score("execute if block 8 -60 8 #e:"),
      itemTag: await score("execute if items block 10 -60 8 container.0 #e:"),
      structure: [await score("place template e: 12 -60 8"), await score("execute if block 12 -60 8 iron_block")],
    };
  } finally {
    await java.stop();
  }
}

describe("data pack files named only by their extension", () => {
  it.each(["1.20.5", fixedJavaVersion])("Java %s loads them as <namespace>:", async (version) => {
    const grammar = version === fixedJavaVersion ? undefined : await setupJavaGrammar(javaGrammarSources().find((source) => source.version === version)!);
    const result = await measure(grammar && {
      runtime: { java: grammar.java, serverDirectory: grammar.serverDirectory },
      packFormat: grammar.packFormat, packMinor: grammar.packMinor, functionDirectory: grammar.source.functionDirectory,
    });
    if (process.env.JE2BE_RECORD) {
      let record: Record<string, unknown> = {};
      try { record = JSON.parse(readFileSync(recordPath, "utf8")); } catch { /* the first record */ }
      writeFileSync(recordPath, JSON.stringify({ ...record, [version]: result }, null, 2) + "\n");
    }
    expect(result).toEqual(JSON.parse(readFileSync(recordPath, "utf8"))[version]);
  }, 300_000);
});
