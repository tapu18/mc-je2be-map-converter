import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { MappingLookup, nbt, writeNbt, type MappingTables } from "@je2be/core";
import { collectDatapacks, setupJavaGrammar, testableJavaSources, withTestOnlyJava } from "@je2be/converter";
import { JavaServer } from "./java.ts";
import { rewriteResources } from "./rewrite-resources.ts";
import { clouds, compared, edits, holders, paths, thrown, written } from "./effects-1-20/cases.ts";

/** How Java around 1.20.2 names the effects in NBT, which values it writes and which conditions match (#1668). */
const file = join(import.meta.dirname, "effects-1-20/java.json");
const data = (answer: string): string | null => / has the following (?:entity|block) data: (.*)$/s.exec(answer)?.[1]
  // The effects of a mob have no fixed order.
  ?.replace(/^\[(\{.*\})\]$/s, (_, list: string) => `[${list.split(/(?<=\}), (?=\{)/).sort().join(", ")}]`)
  // Time passes between the summon and the reading, and a mob counts down.
  .replace(/\b([Dd]uration): (\d{4,})/g, (_, key: string, ticks: string) => `${key}: ~${Math.ceil(Number(ticks) / 20000) * 20000}`) ?? null;
const both = ["ActiveEffects", "active_effects"];

async function measure(version: string) {
  const grammar = await setupJavaGrammar(testableJavaSources().find(source => source.version === version)!);
  const java = await JavaServer.start({ runtime: { java: grammar.java, serverDirectory: grammar.serverDirectory } });
  let count = 0;
  /** A mob of its own column, so that nothing touches it. */
  const spawn = async (type: string, nbt = "{}", at?: [x: number, z: number]) => {
    const tag = `m${count++}`, [x, z] = at ?? [2 + count % 28 * 2, 2 + Math.floor(count / 28) * 6];
    await java.exec(`execute positioned ${x} -60 ${z} run summon ${type} ~ ~ ~ ${nbt}`);
    await java.exec(`execute positioned ${x} -60 ${z} run tag @e[distance=..0.9,type=${type},limit=1] add ${tag}`);
    return { selector: `@e[tag=${tag},limit=1]`, x, z };
  };
  const saved = async (selector: string, keys = both) => Object.fromEntries(await keys.reduce<Promise<[string, string | null][]>>(async (all, key) =>
    [...await all, [key, data(await java.exec(`data get entity ${selector} ${key}`))]], Promise.resolve([])));
  const still = "NoAI:1b,NoGravity:1b,Silent:1b";
  try {
    for (const rule of ["doMobSpawning", "doDaylightCycle"]) await java.exec(`gamerule ${rule} false`);
    await java.exec("time set midnight");
    const result = { ids: {} as Record<string, string | null>, written: {} as Record<string, unknown>, compared: {} as Record<string, boolean>, paths: {} as Record<string, unknown>,
      edits: {} as Record<string, unknown>, holders: {} as Record<string, unknown>, thrown: {} as Record<string, unknown>, clouds: {} as Record<string, unknown> };
    const effects = Object.keys((JSON.parse(readFileSync(join(dirname(grammar.commandsPath), "registries.json"), "utf8")) as Record<string, { entries: Record<string, unknown> }>)["minecraft:mob_effect"]!.entries);
    const holder = await spawn("armor_stand", "{NoGravity:1b,Invulnerable:1b}");
    for (const effect of effects) {
      await java.exec(`effect give ${holder.selector} ${effect} 1000`);
      const answer = await saved(holder.selector);
      result.ids[effect] = / ?\b[Ii]d: ("[^"]*"|\d+)/.exec(answer.ActiveEffects ?? answer.active_effects ?? "")?.[1] ?? null;
      await java.exec(`effect clear ${holder.selector}`);
    }
    for (const [name, nbt] of Object.entries(written)) result.written[name] = await saved((await spawn("zombie", `{${still},${nbt.slice(1)}`)).selector);
    const pig = await spawn("pig", `{${still}}`);
    await java.exec(`effect give ${pig.selector} speed 1000 1`);
    await java.exec(`effect give ${pig.selector} strength 1000`);
    for (const nbt of compared) {
      const [yes, no] = [await java.exec(`execute if entity ${pig.selector.replace("]", `,nbt=${nbt}]`)}`), await java.exec(`execute if entity ${pig.selector.replace("]", `,nbt=!${nbt}]`)}`)];
      expect([yes, no].filter(answer => answer.startsWith("Test passed")), nbt).toHaveLength(1);
      result.compared[nbt] = yes.startsWith("Test passed");
    }
    for (const path of paths) result.paths[path] = {
      if: (await java.exec(`execute if data entity ${pig.selector} ${path}`)).startsWith("Test passed"),
      // A filter at the root answers with the whole pig.
      ...(!path.startsWith("{") && { get: data(await java.exec(`data get entity ${pig.selector} ${path}`)) }),
    };
    for (const [name, edit] of Object.entries(edits)) {
      const { selector } = await spawn("zombie", `{${still}}`);
      await java.exec(`effect give ${selector} speed 1000 1`);
      await java.exec(`execute as ${selector} run data ${edit}`);
      result.edits[name] = await saved(selector);
    }
    for (const [name, { summon, block, paths: keys }] of Object.entries(holders)) {
      if (summon) {
        const [, type, nbt] = /^(\S+) ~ ~ ~ (.*)$/.exec(summon)!;
        result.holders[name] = await saved((await spawn(type!, nbt)).selector, keys);
      } else {
        const values: Record<string, string | null> = {};
        await java.exec(`setblock 40 -40 40 minecraft:${block}`);
        for (const key of keys) values[key] = data(await java.exec(`data get block 40 -40 40 ${key}`));
        await java.exec("setblock 40 -40 40 air");
        result.holders[name] = values;
      }
    }
    // Potions and clouds reach some blocks around them.
    const under = async (z: number, cases: Record<string, string>, into: Record<string, unknown>, summon: (nbt: string) => string) => {
      const targets: [string, string][] = [];
      for (const [name, nbt] of Object.entries(cases)) {
        const target = await spawn("pig", `{${still}}`, [8 + targets.length * 20, z]);
        await java.exec(`execute positioned ${target.x} -60 ${target.z} run ${summon(nbt)}`);
        targets.push([name, target.selector]);
      }
      await new Promise(resolve => setTimeout(resolve, 1500));
      for (const [name, selector] of targets) into[name] = await saved(selector);
    };
    await under(40, thrown, result.thrown, tag => `summon potion ~ ~1.5 ~ {Item:{id:"minecraft:splash_potion",Count:1b,tag:${tag}},Motion:[0d,-0.5d,0d]}`);
    await under(56, clouds, result.clouds, nbt => `summon area_effect_cloud ~ ~ ~ ${nbt}`);
    return result;
  } finally { await java.stop(); }
}

it.concurrent.each(["1.20.1", "1.20.2"])("records the effect NBT of Java %s", async version => {
  const result = await measure(version);
  const recorded = (): Record<string, unknown> => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return {}; } };
  if (process.env.JE2BE_RECORD) writeFileSync(file, JSON.stringify({ ...recorded(), [version]: result }, null, 1) + "\n");
  expect(result).toEqual(recorded()[version]);
});

/** Lines with effects that Bedrock or the runtime cannot do, and what the report names. */
const UNCONVERTED: [line: string, reason: RegExp][] = [
  ["summon zombie ~ ~ ~ {ActiveEffects:[{Id:1,Duration:200}]}", /未対応キー: active_effects/],
  ["summon arrow ~ ~ ~ {CustomPotionEffects:[{Id:1,Duration:200}]}", /未対応キー: custom_potion_effects/],
  ["summon mooshroom ~ ~ ~ {EffectId:1,EffectDuration:20}", /未対応キー: stew_effects/],
  ["summon area_effect_cloud ~ ~ ~ {Effects:[{Id:24,Duration:200}]}", /BE にない効果 minecraft:glowing/],
  ["data merge entity @e[limit=1] {ActiveEffects:[{Id:1,Duration:200}]}", /active_effects/],
  ["data modify entity @e[limit=1] ActiveEffects append value {Id:1}", /1\.20\.1 以前の ActiveEffects/],
  ["data remove entity @e[limit=1] ActiveEffects", /entity NBT/],
  ["data get entity @s ActiveEffects", /1\.20\.1 以前の ActiveEffects/],
  ["execute if data entity @s ActiveEffects[{Id:1}] run say a", /active_effects is not supported/],
  ["execute if entity @s[nbt={ActiveEffects:[{Id:1,Amplifier:1b}]}] run say a", /anything but the id/],
  ["execute if entity @s[nbt={ActiveEffects:[{Id:24}]}] run say a", /no Bedrock effect for minecraft:glowing/],
  ["give @a potion{CustomPotionEffects:[{Id:1,Duration:200}]}", /custom_potion_effects/],
  ["give @a suspicious_stew{Effects:[{EffectId:1}]}", /'effects'/],
  ["clear @a potion{CustomPotionEffects:[{Id:1}]}", /custom_potion_effects/],
  ["setblock ~ ~ ~ beacon{Primary:1}", /NBT/],
  ["execute if block ~ ~ ~ beacon{Primary:1} run say a", /primary_effect/],
];
const CONVERTED = ["execute if entity @s[nbt={ActiveEffects:[{Id:1}]}] run say a", "summon area_effect_cloud ~ ~ ~ {Effects:[{Id:1,Duration:200}]}",
  'summon zombie ~ ~ ~ {active_effects:[{id:"minecraft:speed"}]}', "give @a stick{Effects:[1]}"];

it("reports the effects of 1.20.1 that are not converted", async () => {
  const grammar = await setupJavaGrammar(testableJavaSources().find(source => source.version === "1.20.1")!), rewrite = await rewriteResources();
  const world = mkdtempSync(join(tmpdir(), "je2be-effects-"));
  try {
    const functions = join(world, "datapacks/p/data/p/functions"), names = (...values: string[]) => nbt.list("string", values.map(nbt.string));
    mkdirSync(functions, { recursive: true });
    writeFileSync(join(world, "level.dat"), gzipSync(writeNbt({ name: "", tag: nbt.compound({ Data: nbt.compound({
      DataVersion: nbt.int(grammar.dataVersion), DataPacks: nbt.compound({ Enabled: names("vanilla", "file/p"), Disabled: names() }) }) }) }, "java")));
    writeFileSync(join(world, "datapacks/p/pack.mcmeta"), JSON.stringify({ pack: { pack_format: grammar.packFormat, description: "" } }));
    writeFileSync(join(functions, "a.mcfunction"), [...UNCONVERTED.map(([line]) => line), ...CONVERTED].join("\n") + "\n");
    const { packs, report } = withTestOnlyJava(() => collectDatapacks(world, { mappings: new MappingLookup(JSON.parse(readFileSync(rewrite.mappingsJson, "utf8")) as MappingTables), blocksJson: rewrite.blocksJson }));
    expect(packs.find(({ name }) => name === "p")!.functions["p:a"]).toHaveLength(UNCONVERTED.length + CONVERTED.length);
    const reported = (index: number) => report.diagnostics.filter(({ path }) => path.endsWith(`a.mcfunction:${index + 1}`)).map(({ reason, error }) => `${reason} ${error ?? ""}`).join("\n");
    for (const [index, [line, reason]] of UNCONVERTED.entries()) expect(reported(index), line).toMatch(reason);
    for (const [index, line] of CONVERTED.entries()) expect(reported(UNCONVERTED.length + index), line).toBe("");
  } finally { rmSync(world, { recursive: true, force: true }); }
});
