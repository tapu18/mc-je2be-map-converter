import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { fixedJavaDataVersion, fixedJavaVersion, parseCommandTree, type JavaGrammarInstallation } from "@je2be/converter";
import { CommandParser, MappingLookup, type RewriteContext } from "@je2be/core";
import { createHash } from "node:crypto";
import { reportCorpus } from "./coverage-corpus.ts";
import { runtimeCommandCoverage } from "./runtime-coverage.ts";
const commandsJson = `servers/reports-${fixedJavaVersion}/reports/commands.json`;
// check CI prepares JE reports, but does not install versioned grammars or Geyser mappings.
// Supply a fixed-report grammar and a minimal mapping fixture explicitly.
function fixture() {
  const bytes = readFileSync(commandsJson);
  const grammar: JavaGrammarInstallation = {
    version: fixedJavaVersion, dataVersion: fixedJavaDataVersion, packFormat: 121, packMinor: 0, textFormat: "snbt",
    source: {version: fixedJavaVersion, sha1: "fixture", url: "fixture", functionDirectory: "function"},
    java: "unused", serverDirectory: "unused", commandsPath: commandsJson,
    commandsSha256: createHash("sha256").update(bytes).digest("hex"),
  };
  const base: RewriteContext = {
    parser: new CommandParser(parseCommandTree(bytes.toString("utf8")), grammar), blockDefaults: () => ({}),
    mappings: new MappingLookup({schemaVersion: 1, source: {repository: "fixture", revision: "fixture", javaVersion: fixedJavaVersion, bedrockVersion: "test", sha256: {}},
      blocks: [{java: {id: "minecraft:stone", states: {}}, bedrock: {id: "minecraft:stone", states: {}}}], items: []}),
  };
  return {grammar, base};
}
function output(input: string, definitions?: string): string {
  const {grammar, base} = fixture();
  const lines: string[] = [];
  const logger = vi.spyOn(console, "log").mockImplementation((line: string) => { lines.push(line); });
  try { reportCorpus(input, definitions, [grammar], base, fixedJavaVersion); return lines.join("\n"); }
  finally { logger.mockRestore(); }
}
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
    expect(out).toContain("| map-3 | 8 | 5 | 1 | 75.00% | 2 |");
    expect(out).toContain("predicate の equipment が未対応 | 段階2 / #582 | 1 |");
    expect(out).toContain("| map-4 | 1 | 1 |");
    const withoutDefinitions = output(input);
    expect(withoutDefinitions).toContain("定義は未集計");
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
it.skipIf(!existsSync(commandsJson))("uses runtime context selectors while allowing native terminal selectors and rejects missing host readers", () => {
  const {base: context} = fixture();
  const cases = [
    ["execute as @e[level=1] run say Confidential", "selectorOther"],
    ["execute if block ~ ~ ~ #minecraft:logs", "blockRead"],
    ["execute positioned over world_surface run return 1", "blockRead"],
    ["function confidential:secret with entity @s", "entityNbt"],
    ["function confidential:secret with entity @s Brain", "entityNbt"],
    ["function confidential:secret with block ~ ~ ~", "blockArguments"],
    ["setblock ~ ~ ~ chest{Items:[]}", "blockNbt"],
  ] as const;
  for (const [source, reason] of cases) expect(runtimeCommandCoverage(source, context), source).toEqual({handled: false, reason});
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
