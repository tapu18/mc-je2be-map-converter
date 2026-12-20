import { beforeAll, describe, expect, it } from "vitest";
import { CommandParser, executeCommand, loadDatapacks, normalize1_20_5ItemsAndText, RuntimeState, toCommandIR, type NbtTag } from "@je2be/core";
import { collectDatapacks, javaGrammarSources, loadGrammarTree, setupJavaGrammar } from "@je2be/converter";
import { checkJavaSyntax } from "./java-syntax.ts";
import { loadScenarioDatapack, startScenarioJava, type ScenarioJavaVersion } from "./scenario/datapack.ts";

/** Particle options of Java 1.20.4 (#1158): whether 1.20.4 reads them, and the options its area effect cloud then holds. */
const ACCEPTED: Record<string, string> = {
  "flame": "minecraft:flame",
  "minecraft:dust 1 0 0 1": "minecraft:dust 1.00 0.00 0.00 1.00",
  "dust .5 1. -1 10": "minecraft:dust 0.50 1.00 -1.00 4.00",
  "dust 1 0 0 -1": "minecraft:dust 1.00 0.00 0.00 0.01",
  "dust_color_transition 1 0 0 9 0 1 0": "minecraft:dust_color_transition 1.00 0.00 0.00 4.00 0.00 1.00 0.00",
  "block stone": "minecraft:block minecraft:stone",
  "block oak_log[axis=x]": "minecraft:block minecraft:oak_log[axis=x]",
  "block stone[]": "minecraft:block minecraft:stone",
  "block_marker barrier": "minecraft:block_marker minecraft:barrier[waterlogged=false]",
  "falling_dust sand": "minecraft:falling_dust minecraft:sand",
  "item apple": "minecraft:item minecraft:apple",
  "item stick{foo:1b}": "minecraft:item minecraft:stick{foo:1b}",
  "item stick{CustomModelData:3}": "minecraft:item minecraft:stick{CustomModelData:3}",
  "item stick{HideFlags:1}": "minecraft:item minecraft:stick{HideFlags:1}",
  "sculk_charge -2.5": "minecraft:sculk_charge -2.50",
  "shriek -1": "minecraft:shriek -1",
  // The position is the center of the block that holds it.
  "vibration 1.2 -2.7 3 20": "minecraft:vibration 1.50 -2.50 3.50 20",
};
const REJECTED = [
  "dust", "dust 1 0 0", "dust 1 0 0 1 1", "dust  1 0 0 1", "dust 1e0 0 0 1", "dust 1 0 0 1.5d", "dust{color:[1f,0f,0f],scale:1f}",
  "dust_color_transition 1 0 0 0 1 0", "block", "block #logs", "block chest{Items:[]}", "item", "item #logs", "item stick 2",
  "sculk_charge", "shriek", "shriek 1.5", "vibration 1 2 3", "vibration 1 2 3 20.5", "vibration ~ ~ ~ 20",
];
const line = (particle: string) => `particle ${particle} ~ ~ ~ 0 0 0 0 1`;

/** Only the tag types that the particle options use. */
function snbt(tag: NbtTag): string {
  switch (tag.type) {
    case "compound": return `{${[...tag.value].map(([key, value]) => `${JSON.stringify(key)}:${snbt(value)}`).join(",")}}`;
    case "list": return `[${tag.value.map(snbt).join(",")}]`;
    case "intArray": return `[I;${Array.from(tag.value).join(",")}]`;
    case "string": return JSON.stringify(tag.value);
    case "float": return `${tag.value.toFixed(6)}f`;
    case "byte": return `${tag.value}b`;
    case "int": return String(tag.value);
    default: throw new Error(`unexpected ${tag.type}`);
  }
}

async function prepare(version: string) {
  const source = javaGrammarSources().find(source => source.version === version)!;
  const grammar = await setupJavaGrammar(source);
  const parser = new CommandParser(loadGrammarTree(grammar), grammar);
  const scenario: ScenarioJavaVersion = {
    runtime: { java: grammar.java, serverDirectory: grammar.serverDirectory }, packFormat: grammar.packFormat,
    packMinor: grammar.packMinor, functionDirectory: source.functionDirectory,
  };
  const syntax = async (commands: string[]) =>
    (await checkJavaSyntax(commands, { runtime: { ...scenario.runtime, ...scenario } })).map(({ command, ok }) => [command, ok]);
  return { parser, scenario, syntax, ours: (commands: string[]) => commands.map(command => [command, parser.parse(command).ok]) };
}

describe("particle options around Java 1.20.5 (#1158)", () => {
  let old: Awaited<ReturnType<typeof prepare>>;
  let next: Awaited<ReturnType<typeof prepare>>;
  beforeAll(async () => { old = await prepare("1.20.4"); next = await prepare("1.20.5"); }, 300_000);

  it("reads the same options as Java 1.20.4", async () => {
    const accepted = [...Object.keys(ACCEPTED).map(line), "particle dust 1 0 0 1", "execute as @a run particle dust 1 0 0 1 ~ ~ ~ 0 0 0 0 1 force @a"];
    const rejected = REJECTED.map(line);
    const expected = [...accepted.map(command => [command, true]), ...rejected.map(command => [command, false])];
    expect(await old.syntax([...accepted, ...rejected])).toEqual(expected);
    expect(old.ours([...accepted, ...rejected])).toEqual(expected);
  });

  it("normalizes them to options that Java 1.20.5 reads, where the old form is rejected", async () => {
    const withOptions = Object.keys(ACCEPTED).filter(particle => particle !== "flame").map(line);
    const normalized = withOptions.map(command => {
      const parsed = old.parser.parse(command);
      if (!parsed.ok) throw new Error(parsed.error.message);
      const result = normalize1_20_5ItemsAndText(toCommandIR(command, parsed.nodes));
      const value = result.ok ? result.ir.command?.nodes[0]?.value : undefined;
      if (value?.kind !== "particle" || !value.options) throw new Error(`no options: ${command}`);
      return line(value.id + snbt(value.options));
    });
    const expected = [...withOptions.map(command => [command, false]), ...normalized.map(command => [command, true])];
    expect(await next.syntax([...withOptions, ...normalized])).toEqual(expected);
    expect(next.ours([...withOptions, ...normalized])).toEqual(expected);
  });

  it("runs the other lines of a 1.20.4 function with particles as Java does", async () => {
    const lines = ["scoreboard players set before p 1", ...Object.keys(ACCEPTED).map(line), "scoreboard players add after p 2"];
    const functions = { "p:setup": ["scoreboard objectives add p dummy"], "p:main": lines };
    const java = await startScenarioJava({ functions: {} }, old.scenario);
    const held: Record<string, string | undefined> = {};
    const scores: Record<string, number> = {};
    let converted: ReturnType<typeof collectDatapacks>;
    try {
      await loadScenarioDatapack(java, { functions }, [], old.scenario);
      await java.exec("function p:setup");
      await java.exec("function p:main");
      for (const name of ["before", "after"]) scores[name] = Number(/ has (-?\d+) \[/.exec(await java.exec(`scoreboard players get ${name} p`))?.[1]);
      await java.exec("forceload add 0 0");
      for (const [index, particle] of Object.keys(ACCEPTED).entries()) {
        await java.exec(`summon area_effect_cloud 2 -59 2 {Duration:9999,Tags:["p${index}"],Particle:${JSON.stringify(particle)}}`);
        held[particle] = /entity data: "(.*)"$/.exec((await java.exec(`data get entity @e[tag=p${index},limit=1] Particle`)).trim())?.[1];
      }
      await java.exec("save-all flush");
      converted = collectDatapacks(java.worldDirectory);
    } finally { await java.stop(); }
    expect(scores).toEqual({ before: 1, after: 2 });
    expect(held).toEqual(ACCEPTED);

    const pack = converted.packs.find(pack => pack.name === "je2be-scenario")!;
    expect(pack.functions["p:main"]).toHaveLength(lines.length);
    expect(converted.report.diagnostics.filter(d => d.reason === "command parse failed")).toEqual([]);
    let particles = 0;
    // The bundled host also skips the lines it cannot run.
    const state = new RuntimeState({ entities: () => [], readBlock: () => undefined, unsupportedLine: () => {}, runNative(command) {
      if (command.name === "particle") particles++;
      return { success: false, error: "unsupported" };
    } });
    loadDatapacks(state, { schemaVersion: 1, packs: converted.packs });
    for (const call of ["function p:setup", "function p:main"]) {
      const parsed = old.parser.parse(call);
      if (!parsed.ok) throw new Error(parsed.error.message);
      executeCommand(state, toCommandIR(call, parsed.nodes));
    }
    expect(particles).toBe(Object.keys(ACCEPTED).length);
    expect({ before: state.scores.get("before", "p"), after: state.scores.get("after", "p") }).toEqual(scores);
  });
});
