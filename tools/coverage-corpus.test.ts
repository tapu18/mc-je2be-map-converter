import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { fixedJavaDataVersion, fixedJavaVersion, parseCommandTree, type JavaGrammarInstallation } from "@je2be/converter";
import { CommandParser, MappingLookup, type RewriteContext } from "@je2be/core";
import { createHash } from "node:crypto";
import { reportCorpus, type CorpusOptions } from "./coverage-corpus.ts";
import { runtimeCommandCoverage } from "./runtime-coverage.ts";
const commandsJson = `servers/reports-${fixedJavaVersion}/reports/commands.json`;
// check CI prepares JE reports, but does not install versioned grammars or Geyser mappings.
// Supply a fixed-report grammar and a minimal mapping fixture explicitly.
function fixture(commandsPath = commandsJson) {
  const bytes = readFileSync(commandsPath);
  const grammar: JavaGrammarInstallation = {
    version: fixedJavaVersion, dataVersion: fixedJavaDataVersion, packFormat: 121, packMinor: 0, textFormat: "snbt",
    source: {version: fixedJavaVersion, sha1: "fixture", url: "fixture", functionDirectory: "function"},
    java: "unused", serverDirectory: "unused", commandsPath,
    commandsSha256: createHash("sha256").update(bytes).digest("hex"),
  };
  const base: RewriteContext = {
    parser: new CommandParser(parseCommandTree(bytes.toString("utf8")), grammar), blockDefaults: () => ({}), sourceVersion: fixedJavaVersion,
    mappings: new MappingLookup({schemaVersion: 1, source: {repository: "fixture", revision: "fixture", javaVersion: fixedJavaVersion, bedrockVersion: "test", sha256: {}},
      blocks: [{java: {id: "minecraft:stone", states: {}}, bedrock: {id: "minecraft:stone", states: {}}}], items: []}),
  };
  return {grammar, base};
}
function output(input: string, definitions?: string, options?: CorpusOptions, {grammar, base} = fixture()): string {
  const lines: string[] = [];
  const logger = vi.spyOn(console, "log").mockImplementation((line: string) => { lines.push(line); });
  try { reportCorpus(input, definitions, [grammar], base, fixedJavaVersion, options); return lines.join("\n"); }
  finally { logger.mockRestore(); }
}
it("uses the selected Java version for legacy commands and uncached definitions (#821)", () => {
  const dir = mkdtempSync(join(tmpdir(), "coverage-821-"));
  try {
    const commandsPath = join(dir, "grammar.json");
    writeFileSync(commandsPath, JSON.stringify({
      type: "root", children: {schedule: {type: "literal", children: {clear: {type: "literal", children: {
        function: {type: "argument", parser: "brigadier:string", properties: {type: "greedy"}, executable: true},
      }}}}},
    }));
    const {grammar, base} = fixture(commandsPath);
    const legacy: JavaGrammarInstallation = {
      ...grammar, version: "1.20.6", dataVersion: 3839, packFormat: 41, textFormat: "json",
      source: {...grammar.source, version: "1.20.6", functionDirectory: "functions"},
    };
    const input = join(dir, "commands.jsonl"), definitions = join(dir, "defs.jsonl");
    writeFileSync(input, JSON.stringify({map: 1, dataVersion: legacy.dataVersion, source: "fn", cmd: "schedule clear test:example"}));
    expect(output(input, undefined, undefined, {grammar: legacy, base})).toContain("| map-1 | 1 | 1 | 0 | 100.00% | 0 | 0 | 0.00% |");

    // No command rows, so the definitions path must construct its own context.
    writeFileSync(input, "");
    writeFileSync(definitions, JSON.stringify({
      map: 2, dataVersion: legacy.dataVersion, source: "advancement",
      definition: {criteria: {inventory: {trigger: "minecraft:inventory_changed", conditions: {slots: {empty: 34}}}}},
    }));
    expect(output(input, definitions, undefined, {grammar: legacy, base}))
      .toContain("| map-2 | 進捗の自動達成条件が未対応 | 段階2 / #176 | 1 |");
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
it.skipIf(!existsSync(commandsJson))("reports core, delegates, unsupported arguments and definitions without publishing input", () => {
  const dir = mkdtempSync(join(tmpdir(), "coverage-419-"));
  try {
    const rows = ["function confidential:secret", "scoreboard players set PrivateHolder PrivateObjective 1", "data merge storage confidential:secret {PrivateKey:1}",
      "schedule function confidential:secret 1t", "return 1", "say ConfidentialText", "kill @e[nbt={ConfidentialNbt:1b}]", "$say $(ConfidentialMacro)"];
    const input = join(dir, "commands.jsonl"), definitions = join(dir, "definitions.jsonl");
    writeFileSync(input, rows.map(cmd => JSON.stringify({map: 3, dataVersion: fixedJavaDataVersion, source: "fn", cmd})).join("\n"));
    writeFileSync(definitions, [
      {map: 3, definition: {condition: "minecraft:entity_properties", entity: "this", predicate: {equipment: {ConfidentialSlot: 1}}}},
      {map: 4, definition: {condition: "confidential:secret"}},
    ].map(r => JSON.stringify({...r, dataVersion: fixedJavaDataVersion, source: "predicate"})).join("\n"));
    const out = output(input, definitions);
    expect(out).not.toMatch(/confidential|Private|Confidential/);
    expect(out).toContain("| map-3 | 8 | 5 | 1 | 75.00% | 2 | 0 | 0.00% |");
    expect(out).toContain("predicate の equipment の一部が未対応 | 段階2 / #1021 | 1 |");
    expect(out).toContain("| map-4 | 1 | 1 | 0 |");
    const withoutDefinitions = output(input);
    expect(withoutDefinitions).toContain("定義は未集計");
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
it.skipIf(!existsSync(commandsJson))("breaks unsupported reasons down by grammar forms with line and map counts, without names or values (#611)", () => {
  const dir = mkdtempSync(join(tmpdir(), "coverage-611-"));
  try {
    const rows: [number, string][] = [
      [1, "execute if score @s PrivateObjective matches 1 run particle confidential:dust ~ ~ ~ 0 0 0 0 1 force @a"],
      [2, "execute as @e[tag=PrivateTag] at @s if score PrivateHolder PrivateObjective matches 1.. run particle minecraft:flame ~ ~ ~ 0 0 0 0 1"],
      [2, "particle minecraft:flame ~ ~ ~ 0 0 0 0 1"],
      [1, "data merge entity @s {ConfidentialNbt:1b}"],
      [2, "data merge entity @e[limit=1,tag=PrivateTag] {ConfidentialNbt:\"ConfidentialText\"}"],
      [3, "execute summon minecraft:item run function confidential:secret"],
      [3, "tellraw @s {\"text\":\"ConfidentialText\",\"click_event\":{\"action\":\"run_command\",\"command\":\"/say ConfidentialClick\"}}"],
      [3, "$particle $(ConfidentialMacro) ~ ~ ~"],
      [3, "ConfidentialCommand PrivateArgument"],
    ];
    const input = join(dir, "commands.jsonl");
    writeFileSync(input, rows.map(([map, cmd]) => JSON.stringify({map, dataVersion: fixedJavaDataVersion, source: "fn", cmd})).join("\n"));
    const plain = output(input);
    expect(plain).not.toContain("--breakdown");
    // The only stage 1 row is in map 3; its macro and syntax errors, and the stage 2 rows elsewhere, do not count (#900).
    expect(plain).toContain("| map-3 | 4 | 0 | 0 | 0.00% | 4 | 1 | 25.00% |");
    expect(plain).toContain("段階1が受け持つ型の未対応：1 行（全 9 行の 11.11%）・1 作品（全 3 作品）");
    expect(plain).toContain("| summon のエンティティ種別が未対応 | 段階1 / #1212 | 1 | 1 |");
    expect(plain).toContain("| map-3 | クリックの変換が未対応 | 段階2 / #178 | 1 |");
    const out = output(input, undefined, {breakdown: 2});
    expect(out.startsWith(plain)).toBe(true);
    const breakdown = out.slice(plain.length);
    expect(breakdown).not.toMatch(/confidential|Private|Confidential|flame|dust|minecraft:item|tag=|matches 1/);
    expect(breakdown).toContain("| 粒子の委譲が未対応 | 段階2 / #188 | 3 | 2 |");
    expect(breakdown).toContain("| 粒子の委譲が未対応 | 末尾命令 | `particle` | 3 | 2 |");
    // Forms sort by lines; the remainder beyond the top 2 is folded. Each distinct modifier counts once per row.
    expect(breakdown).toContain("| 粒子の委譲が未対応 | 拒否箇所 | `particle <minecraft:particle> <minecraft:vec3> <minecraft:vec3> <brigadier:float> <brigadier:integer>` | 2 | 1 |");
    expect(breakdown).toMatch(/\| 粒子の委譲が未対応 \| 修飾子 \| `if score` \| 2 \| 2 \|/);
    expect(breakdown).toContain("| 粒子の委譲が未対応 | 修飾子 | 他 2 形 | 2 | - |");
    expect(breakdown).toContain("| 粒子の委譲が未対応 | 拒否箇所 | `particle <minecraft:particle> <minecraft:vec3> <minecraft:vec3> <brigadier:float> <brigadier:integer> force @a` | 1 | 1 |");
    expect(breakdown).toContain("| summon のエンティティ種別が未対応 | 修飾子 | `summon` | 1 | 1 |");
    expect(breakdown).toContain("| エンティティ NBT の未対応の投影・操作 | 末尾命令 | `data merge entity` | 2 | 2 |");
    expect(breakdown).toContain("`data merge entity @s <minecraft:nbt_compound_tag>`");
    expect(breakdown).toContain("| summon のエンティティ種別が未対応 | 拒否箇所 | `executeStep: summon <minecraft:resource>` | 1 | 1 |");
    expect(breakdown).toContain("| クリックの変換が未対応 | 拒否箇所 | `tellraw @s <minecraft:component>` | 1 | 1 |");
    expect(breakdown).toContain("| マクロの具体値がなく判定できない | 拒否箇所 | `（パース前に判定、形なし）` | 1 | 1 |");
    expect(breakdown).toContain("| 構文不受理 | 拒否箇所 | `（パース前に判定、形なし）` | 1 | 1 |");
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
it.skipIf(!existsSync(commandsJson))("uses runtime context selectors while allowing native terminal selectors and rejects missing host readers", () => {
  const {base: context} = fixture();
  const cases = [
    ["execute if block ~ ~ ~ #minecraft:logs", "blockRead"],
    ["execute positioned over world_surface run return 1", "blockRead"],
    ["execute as @e[sort=sideways] run return 1", "selector"],
    ["function confidential:secret with entity @s", "entityNbt"],
    ["function confidential:secret with entity @s Brain", "entityNbt"],
    ["function confidential:secret with block ~ ~ ~", "blockArguments"],
    ["data merge block ~ ~ ~ {Text1:'x'}", "blockNbt"],
    ["data modify block ~ ~ ~ Items[0].tag set value {}", "containerNbt"],
  ] as const;
  for (const [source, reason] of cases) expect(runtimeCommandCoverage(source, context), source).toEqual({handled: false, reason});
  expect(runtimeCommandCoverage("execute as @e[level=1,y_rotation=170..-170,type=#minecraft:skeletons] run return 1", context)).toEqual({handled: true, route: "core"});
  expect(runtimeCommandCoverage("function confidential:secret with entity @s data.quest", context)).toEqual({handled: true, route: "core"});
  expect(runtimeCommandCoverage("execute if loaded ~ ~ ~ run return 1", context)).toEqual({handled: true, route: "core"});
  expect(runtimeCommandCoverage("execute if biome ~ ~ ~ minecraft:plains run return 1", context)).toEqual({handled: true, route: "core"});
  expect(runtimeCommandCoverage("execute if blocks ~ ~ ~ ~ ~ ~ ~ ~ ~ all", context)).toEqual({handled: true, route: "core"});
  expect(runtimeCommandCoverage("setblock ~ ~ ~ stone", context)).toEqual({handled: true, route: "host"});
  expect(runtimeCommandCoverage("execute as @e[dx=1] run function confidential:secret", context)).toEqual({handled: true, route: "core"});
  expect(runtimeCommandCoverage("kill @e[dx=1]", context)).toEqual({handled: true, route: "host"});
});
it("extracts predicate and advancement JSON beside function lines, including nested ZIPs and definition-only maps", () => {
  const dir = mkdtempSync(join(tmpdir(), "definition-419-"));
  try {
    const archive = join(dir, "pack.zip"), definitions = join(dir, "defs.jsonl");
    execFileSync("python3", ["-c", `
import io,json,sys,zipfile
p=io.BytesIO()
with zipfile.ZipFile(p,'w') as z:
 z.writestr('pack.mcmeta',json.dumps({'pack':{'pack_format':48}}))
 z.writestr('data/private/predicate/secret.json',json.dumps({'condition':'private:secret'}))
 z.writestr('data/private/advancement/secret.json','invalid JSON')
 z.writestr('data/private/function/secret.mcfunction','say secret')
with zipfile.ZipFile(sys.argv[1],'w') as z: z.writestr('pack.zip',p.getvalue())
`, archive]);
    const out = execFileSync("python3", ["-I", "scripts/dump_commands.py", archive, "--definitions", definitions], {encoding: "utf8"});
    expect(JSON.parse(out)).toMatchObject({map: 0, source: "fn", cmd: "say secret"});
    expect(readFileSync(definitions, "utf8").trim().split("\n").map(s => JSON.parse(s))).toEqual([
      {map: 0, dataVersion: null, packFormatRange: {min: [48, 0], max: [48, 0]}, source: "predicate", definition: {condition: "private:secret"}},
      {map: 0, dataVersion: null, packFormatRange: {min: [48, 0], max: [48, 0]}, source: "advancement", definition: null},
    ]);
    expect(() => execFileSync("python3", ["-I", "scripts/dump_commands.py", archive, "--definitions", definitions], {stdio: "pipe"})).toThrow();
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
