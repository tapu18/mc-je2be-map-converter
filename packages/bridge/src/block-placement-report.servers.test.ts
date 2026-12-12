// #387: the ledger's 97 deferred shapes must reach the author's conversion report.
import { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { writeNbt, type NbtTag } from "@je2be/core";
import { paths } from "./paths.ts";
import { loadRewriteContext, javaGrammarSources, setupJavaGrammar, collectDatapacks, collectWarnings, MARKDOWN_ROWS_PER_CODE, renderMarkdownReport, type ConvertReport } from "@je2be/converter";

it("reports every deferred block placement shape with its function line and reason (#387, #574)", async () => {
  const ctx = loadRewriteContext({ commandsJson: paths.commandsReport, blocksJson: paths.blocksReport, mappingsJson: paths.mappings }, "snbt");
  const rows: { family: string; id: string; method: string; evidence: { confidence: string } }[] = readFileSync(new URL("../../../docs/compatibility.jsonl", import.meta.url), "utf8").trim().split("\n").map(line => JSON.parse(line));
  const blockRows = rows.filter(row => row.family === "command" && /^(clone|fill|setblock) /.test(row.id));
  expect(blockRows).toHaveLength(121);
  const supported = blockRows.filter(row => row.method === "native" || row.method === "rewrite");
  expect(supported).toHaveLength(24);
  expect(supported.every(row => row.evidence.confidence === "measured")).toBe(true);
  const deferred = blockRows.filter(row => row.method === "uninvestigated");
  expect(deferred).toHaveLength(97);
  for (const row of deferred) {
    expect(row).toMatchObject({ issue: 574, implementation: "unknown", evidence: {
      confidence: "measured", source: expect.stringContaining("block-placement.servers.test.ts"),
      scope: expect.stringMatching(/BDS 1.26.66.1.*syntax error/),
    } });
  }
  const values: Record<string, string> = {
    "minecraft:block_pos": "0 -49 0", "minecraft:block_state": "minecraft:stone",
    "minecraft:block_predicate": "minecraft:stone", "minecraft:dimension": "minecraft:overworld",
  };
  const commands = deferred.map(row => row.id.replace(/\w+<([^>]+)>/g, (_, parser: string) => {
    if (!values[parser]) throw new Error(`Missing argument: ${parser}`);
    return values[parser];
  }));
  // Include the execute-run path used by maps as well as the bare terminal.
  const lines = [...commands, ...commands.map(command => `execute positioned ~ ~ ~ run ${command}`)];
  const world = mkdtempSync(join(tmpdir(), "je2be-block-report-"));
  const compound = (entries: [string, NbtTag][]): NbtTag & { type: "compound" } => ({ type: "compound", value: new Map(entries) });
  try {
    const config = JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8"));
    writeFileSync(join(world, "level.dat"), gzipSync(writeNbt({ name: "", tag: compound([["Data", compound([
      ["DataVersion", { type: "int", value: config.java.dataVersion }],
      ["DataPacks", compound([["Disabled", { type: "list", elementType: "string", value: [] }], ["Enabled", { type: "list", elementType: "string", value: ["vanilla", "file/probe"].map(value => ({ type: "string", value })) }]])],
    ])]]) }, "java")));
    const pack = join(world, "datapacks/probe");
    const grammar = await setupJavaGrammar(javaGrammarSources().find(grammar => grammar.version === config.java.version)!);
    mkdirSync(join(pack, "data/probe/function"), { recursive: true });
    writeFileSync(join(pack, "pack.mcmeta"), JSON.stringify({ pack: { min_format: [grammar.packFormat, grammar.packMinor ?? 0], max_format: [grammar.packFormat, grammar.packMinor ?? 0] } }));
    writeFileSync(join(pack, "data/probe/function/deferred.mcfunction"), lines.join("\n") + "\n");
    const result = collectDatapacks(world, { mappings: ctx.mappings, blocksJson: paths.blocksReport });
    expect(result.nativeCommands).toEqual([]);
    expect(result.report.nativeLines).toEqual({ delegated: 0, undelegated: lines.length });
    expect(result.report.diagnostics).toHaveLength(lines.length);
    const report: ConvertReport = { datapacks: result.report, scores: { objectives: 0, participants: 0, skipped: [] }, storage: { entries: 0, errors: [] }, entities: { scheduled: 0, skipped: [], fields: [] } };
    const warnings = collectWarnings(report);
    const render = (shown: typeof warnings) => renderMarkdownReport(report, shown, { converterVersion: "test", chunkerVersion: "test", mappingJavaVersion: config.java.version });
    // 同じコードの警告は、まとめて出すと先頭だけになる（#643）。行ごとの理由は 1 件ずつ描画して確かめる。
    expect(render(warnings)).toContain(`| ほか ${lines.length - MARKDOWN_ROWS_PER_CODE} 件（全件は JSON レポートを参照） |`);
    for (const [index, command] of lines.entries()) {
      expect(result.report.diagnostics[index]).toMatchObject({ command, path: `data/probe/function/deferred.mcfunction:${index + 1}`, reason: "native rewrite unsupported", error: expect.stringMatching(/strict|ディメンション指定|組み合わせ/) });
      expect(warnings[index]).toMatchObject({ severity: "action", code: "DP_NATIVE_UNSUPPORTED", what: command, detail: result.report.diagnostics[index]!.error });
      const markdown = render([warnings[index]!]);
      expect(markdown).toContain(`data/probe/function/deferred.mcfunction:${index + 1}`);
      expect(markdown).toContain(result.report.diagnostics[index]!.error!);
    }
  } finally { rmSync(world, { recursive: true, force: true }); }
});
