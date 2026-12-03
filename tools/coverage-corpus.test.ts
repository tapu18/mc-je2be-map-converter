import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { fixedJavaDataVersion, fixedJavaVersion, loadRewriteContext } from "@je2be/converter";
import { runtimeCommandCoverage } from "./runtime-coverage.ts";
const commandsJson = `servers/reports-${fixedJavaVersion}/reports/commands.json`;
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
    const out = execFileSync(process.execPath, ["tools/coverage-corpus.ts", input, definitions], {encoding: "utf8"});
    expect(out).not.toMatch(/confidential|Private|Confidential/);
    expect(out).toContain("| map-3 | 8 | 5 | 1 | 75.00% | 2 |");
    expect(out).toContain("predicate の equipment が未対応 | 段階2 / #582 | 1 |");
    expect(out).toContain("| map-4 | 1 | 1 |");
    const withoutDefinitions = execFileSync(process.execPath, ["tools/coverage-corpus.ts", input], {encoding: "utf8"});
    expect(withoutDefinitions).toContain("定義は未集計");
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
it.skipIf(!existsSync(commandsJson))("uses runtime context selectors while allowing native terminal selectors and rejects missing host readers", () => {
  const context = loadRewriteContext({commandsJson, blocksJson: `servers/reports-${fixedJavaVersion}/reports/blocks.json`, mappingsJson: "servers/mappings/mappings.json"}, "snbt");
  const cases = [
    ["execute as @e[dx=1] run function confidential:secret", "selectorBox"],
    ["execute as @e[level=1] run say Confidential", "selectorOther"],
    ["execute if loaded ~ ~ ~ run return 1", "blockRead"],
    ["execute positioned over world_surface run return 1", "blockRead"],
    ["function confidential:secret with entity @s", "entityArguments"],
    ["function confidential:secret with block ~ ~ ~", "blockArguments"],
    ["setblock ~ ~ ~ chest{Items:[]}", "blockNbt"],
  ] as const;
  for (const [source, reason] of cases) expect(runtimeCommandCoverage(source, context), source).toEqual({handled: false, reason});
  expect(runtimeCommandCoverage("setblock ~ ~ ~ stone", context)).toEqual({handled: true, route: "host"});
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
