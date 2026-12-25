// #1016: `clone` and shell fills beyond Bedrock's block limit must reach the author's conversion report, line by line.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CommandParser, MappingLookup, RuntimeState, type CommandTreeNode, type RewriteContext } from "@je2be/core";
import { collectWarnings, compileRuntimeChain, loadBlockDefaults, renderMarkdownReport, type ConvertReport } from "@je2be/converter";
import { BlockTags } from "../packages/converter/src/block-tags.ts";
import { reportNativeDelegation, resolveNativeDelegation } from "../packages/converter/src/datapack-checks.ts";
import type { DatapackCollection } from "../packages/converter/src/datapack-collection.ts";
import { paths } from "../packages/bridge/src/paths.ts";

const ctx: RewriteContext = {
  parser: new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt", version: "26.3"}),
  blockDefaults: loadBlockDefaults(paths.blocksReport),
  mappings: new MappingLookup({schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, items: [],
    blocks: [{java: {id: "minecraft:stone", states: {}}, bedrock: {id: "minecraft:stone", states: {}}}]}),
};
const rejected = ["clone 0 0 0 31 31 32 100 0 0", "clone 0 0 0 31 31 32 1 0 0 replace force", "fill 0 0 0 31 31 32 stone hollow", "fill 0 0 0 31 31 32 stone outline"];
const render = (report: ConvertReport) => renderMarkdownReport(report, collectWarnings(report), {converterVersion: "test", chunkerVersion: "test", mappingJavaVersion: "26.3"});
const empty: ConvertReport = {datapacks: {functions: 0, omitted: [], nativeLines: {delegated: 0, undelegated: 0}, diagnostics: []},
  scores: {objectives: 0, participants: 0, skipped: []}, storage: {entries: 0, errors: []}, entities: {scheduled: 0, skipped: [], fields: []}};

it("reports each function line as needing action, with the reason", () => {
  const lines = [...rejected, "fill 0 0 0 31 31 32 stone", "clone 0 0 0 ~ ~ ~ 100 0 0"];
  const path = (index: number) => `data/p/function/a.mcfunction:${index + 1}`;
  const collection = {diagnostics: [], pendingNative: [{pack: "p", context: {...ctx, sourceVersion: "26.3"},
    sites: lines.map((line, index) => ({path: path(index), start: 0, end: line.length, line}))}]} as unknown as DatapackCollection;
  const nativeLines = reportNativeDelegation(resolveNativeDelegation(collection, new BlockTags(() => ({error: ""})), undefined), collection);
  expect(nativeLines).toEqual({delegated: 2, undelegated: rejected.length});
  const report = {...empty, datapacks: {...empty.datapacks, nativeLines, diagnostics: collection.diagnostics}};
  const warnings = collectWarnings(report).filter(warning => warning.area === "datapack");
  expect(warnings).toMatchObject([
    ...rejected.map((what, index) => ({severity: "action", where: expect.stringContaining(path(index)), what, detail: expect.stringMatching(/33792 ブロック.*分割に未対応/)})),
    // The split fill needs no report. The size of the last line is known only at run time.
    {severity: "caution", where: expect.stringContaining(path(lines.length - 1)), detail: expect.stringContaining("実行時に決まり")},
  ]);
  for (const index of rejected.keys()) expect(render(report)).toContain(path(index));
});

it("reports each command block of a chain whose other blocks still run", () => {
  const blocks = [...rejected, "say x"].map((command, z) => ({
    dimension: "minecraft:overworld", pos: [0, 0, z] as [number, number, number], kind: z ? "chain" as const : "impulse" as const, facing: "south" as const,
    conditional: false, auto: true, trackOutput: false, command,
  }));
  const result = compileRuntimeChain([blocks[0]!, ...blocks.slice(1)], ctx, "26.3", "snbt", new RuntimeState(), new Map());
  if ("reason" in result) throw Error(result.reason);
  expect(result.skipped).toHaveLength(rejected.length);
  const head = {dimension: "minecraft:overworld", pos: blocks[0]!.pos};
  const report: ConvertReport = {...empty, commands: {textFormat: "snbt", counts: {rewritten: 0, unchanged: 0, unsupported: 0, invalid: 0}, commandBlocks: [], hazards: [],
    chains: [{head, blocks: blocks.map(block => block.pos), status: "runtime", launcherId: "x", reason: "BE コマンド 1 個に変換できない命令があり、チェーン全体をランタイムで実行する", at: head, skipped: result.skipped}]}};
  const actions = collectWarnings(report).filter(warning => warning.severity === "action");
  expect(actions).toHaveLength(rejected.length);
  for (const [z, action] of actions.entries()) {
    expect(action.where).toContain(`(0, 0, ${z})`);
    expect(`${action.message} ${action.detail ?? ""}`).toMatch(/33792 ブロック.*分割に未対応/);
  }
});
