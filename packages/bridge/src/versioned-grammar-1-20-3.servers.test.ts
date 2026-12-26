import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { ARGUMENT_PARSERS, CommandParser, selectCommandGrammar, type CommandTreeNode } from "@je2be/core";
import { collectDatapacks, javaGrammarSources, loadGrammarTree, loadJavaGrammars, setupJavaGrammar, testableJavaSources } from "@je2be/converter";
import { JavaServer } from "./java.ts";
import { checkJavaSyntax } from "./java-syntax.ts";

const at = (particle: string) => `particle ${particle} ~ ~ ~ 0 0 0 0 1`;

/** Commands with the item, item predicate and particle forms before Java 1.20.5. */
const ACCEPTED = [
  "give @a stone", "give @a stone{a:1b} 2", "give @a minecraft:stick{CustomModelData:3,display:{Name:'{\"text\":\"x\"}'}}",
  "item replace entity @a weapon.mainhand with stick{Enchantments:[{id:\"minecraft:sharpness\",lvl:1s}]} 1",
  "item replace block 0 0 0 container.0 with stone{}",
  "clear @a stone{a:1b} 0", "clear @a #minecraft:logs{a:1b}", "clear @a #minecraft:logs",
  "execute as @a run clear @s stick{a:1b,b:{c:[1,2]}} 1",
  at("flame"), at("dust 1 0 0 1"), at("dust_color_transition 1 0 0 1 0 1 0"), at("block oak_log[axis=x]"), at("falling_dust sand"),
  at("item stick{a:1b}"), at("sculk_charge 0.5"), at("shriek 1"), at("vibration 1 2 3 20"), "particle dust 1 0 0 1",
];
const REJECTED = [
  "give @a stone[damage=1]", "give @a stone[custom_data={a:1b}]", "give @a #minecraft:logs", "give @a stone{a:1b", "give @a stone {a:1b}",
  "clear @a stone[damage=1]", "clear @a *", "clear @a stone[custom_data~{a:1b}]", "execute if items entity @a weapon.* stick",
  at("dust"), at("dust{color:[1f,0f,0f],scale:1f}"), at("block{block_state:\"minecraft:stone\"}"), at("item{item:\"minecraft:stick\"}"), at("shriek 1.5"),
];

const release = (version: string) => setupJavaGrammar(testableJavaSources().find(source => source.version === version)!);

describe("Java 1.20.3 (#1665)", () => {
  it("accepts and rejects the forms before 1.20.5 as Java does", async () => {
    const grammar = await release("1.20.3");
    const parser = new CommandParser(loadGrammarTree(grammar), grammar);
    const expected = [...ACCEPTED.map(command => [command, true]), ...REJECTED.map(command => [command, false])];
    const commands = [...ACCEPTED, ...REJECTED];
    const java = await checkJavaSyntax(commands, { runtime: { ...grammar, functionDirectory: grammar.source.functionDirectory } });
    expect(java.map(({ command, ok }) => [command, ok])).toEqual(expected);
    expect(commands.map(command => [command, parser.parse(command).ok])).toEqual(expected);
  });

  it("is selected for its worlds, and shares pack format 26 with 1.20.4", async () => {
    const [grammar, next] = [await release("1.20.3"), await release("1.20.4")];
    // The same grammar, so that a pack without a DataVersion is not ambiguous.
    expect(grammar.commandsSha256).toBe(next.commandsSha256);
    // Blocks, states and IDs are the same too, so that no name needs a step between the two.
    for (const report of ["blocks.json", "registries.json"]) {
      const [a, b] = [grammar, next].map(({ commandsPath }) => readFileSync(join(dirname(commandsPath), report)));
      expect(a!.equals(b!), report).toBe(true);
    }
    const installed = loadJavaGrammars();
    expect(selectCommandGrammar(installed, { dataVersion: 3698 })).toMatchObject({ ok: true, grammar: { version: "1.20.3" }, matchedBy: "data-version" });
    expect(selectCommandGrammar(installed, { packFormatRange: { min: [26, 0], max: [26, 0] } })).toMatchObject({ ok: true, grammar: { version: "1.20.4" }, matchedBy: "pack-format" });

    const dir = mkdtempSync(join(tmpdir(), "je2be-1203-"));
    try {
      const pack = join(dir, "legacy");
      mkdirSync(join(pack, "data", "p", "functions"), { recursive: true });
      writeFileSync(join(pack, "pack.mcmeta"), JSON.stringify({ pack: { description: "", pack_format: 26 } }));
      writeFileSync(join(pack, "data", "p", "functions", "main.mcfunction"), ACCEPTED.join("\n") + "\n");
      const java = await JavaServer.start({
        runtime: { java: grammar.java, serverDirectory: grammar.serverDirectory }, datapacks: [pack], initialEnabledPacks: ["vanilla", "file/legacy"],
      });
      let converted: ReturnType<typeof collectDatapacks>;
      try {
        await java.exec("save-all flush");
        converted = collectDatapacks(java.worldDirectory);
      } finally { await java.stop(); }
      const collected = converted.packs.find(({ name }) => name === "legacy")!;
      expect(collected.grammar).toBe("1.20.3");
      expect(collected.functions["p:main"]).toHaveLength(ACCEPTED.length);
      expect(converted.report.diagnostics.filter(({ reason }) => reason === "command parse failed")).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("generates the grammars of 1.20 to 1.20.2 without offering them for conversion", async () => {
    for (const [version, dataVersion, packFormat] of [["1.20", 3463, 15], ["1.20.1", 3465, 15], ["1.20.2", 3578, 18]] as const) {
      const grammar = await release(version);
      expect(grammar).toMatchObject({ version, dataVersion, packFormat, textFormat: "json" });
      const unread = new Set<string>();
      const visit = (node: CommandTreeNode): void => {
        if (node.parser && !ARGUMENT_PARSERS[node.parser]) unread.add(node.parser);
        for (const child of Object.values(node.children ?? {})) visit(child);
      };
      visit(loadGrammarTree(grammar));
      expect([...unread], version).toEqual([]);
      expect(javaGrammarSources().some(source => source.version === version)).toBe(false);
      expect(selectCommandGrammar(loadJavaGrammars(), { dataVersion })).toMatchObject({ ok: false, reason: "unavailable" });
      expect(selectCommandGrammar(loadJavaGrammars(), { packFormat })).toMatchObject({ ok: false, reason: "unavailable" });
    }
  });
});
