import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { evaluatesInRuntime, textFormatFor, toCommandIR, type MappingTables } from "@je2be/core";
import { GEYSER_SOURCE, loadRewriteContext } from "@je2be/converter";
import { applyVerdicts } from "./compatibility-verdicts.ts";
import { attachCorpus } from "./compatibility-corpus.ts";
import { findConfidenceDrops, formatConfidenceDropError, readServerVersions, registryVerdict, verifyRegistryEvidenceTests } from "./compatibility-registry.ts";
import { conditionVerdicts, lootVerdicts, triggerVerdicts } from "./compatibility-conditions.ts";
import { runtimeScenarioLines } from "./compatibility-runtime.ts";
import { executableShapes, executeModifiers, matchedModifiers, methods, probeShape, registries, rowKey, terminalShape, textActions, unknown, type Family, type Row, type Verdict } from "./compatibility-inventory.ts";

const { values } = parseArgs({ options: {
  out: { type: "string" },
  commands: { type: "string" },
  definitions: { type: "string" },
  previous: { type: "string" },
  verdicts: { type: "string" },
  servers: { type: "string" },
  "allow-confidence-drop": { type: "boolean", default: false },
} });
if (!values.out || Boolean(values.commands) !== Boolean(values.definitions)) {
  throw new Error("Usage: npm run ledger:compatibility -- --out DIR [--commands PRIVATE.jsonl --definitions PRIVATE.jsonl] [--previous LEDGER.jsonl] [--servers SERVERS.json] [--allow-confidence-drop]");
}

const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, "utf8")) as T;
const root = fileURLToPath(new URL("../", import.meta.url));
const versions = readServerVersions(values.servers ?? join(root, "tools/servers.json"));
const java = versions.java.version;
const bedrock = versions.bedrock.version;
const reports = join(root, "servers", `reports-${java}`, "reports");
const mappingsJson = join(root, "servers/mappings/mappings.json");
const mappings = readJson<MappingTables>(mappingsJson);
if (mappings.source.javaVersion !== java || mappings.source.revision !== GEYSER_SOURCE.revision || !mappings.sounds || !mappings.particles) {
  throw new Error("Run npm run setup:mappings with the matching Java reports and Geyser revision");
}
verifyRegistryEvidenceTests(root);
const context = loadRewriteContext({
  commandsJson: join(reports, "commands.json"), blocksJson: join(reports, "blocks.json"), mappingsJson,
}, textFormatFor(versions.java.dataVersion));
const registryData = readJson<Record<string, { entries: Record<string, unknown> }>>(join(reports, "registries.json"));
const packFormat = readJson<{ registries: Record<string, { elements: boolean }> }>(join(reports, "datapack.json"));
for (const category of ["advancement", "predicate", "loot_table"]) {
  if (!packFormat.registries["minecraft:" + category]?.elements) {
    throw new Error(`Java datapack report no longer declares ${category} elements`);
  }
}

const rows = new Map<string, Row>();
function add(family: Family, id: string, javaSource: string, verdict: Verdict): void {
  const key = rowKey(family, id);
  if (rows.has(key)) throw new Error(`Duplicate inventory item ${key}`);
  rows.set(key, { family, id, javaSource, ...verdict, frequency: null });
}

const modifiers = executeModifiers(context.parser.root);
for (const [id, path] of executableShapes(context.parser.root)) {
  add("command", id, "commands.json", modifiers.has(id) ? unknown("commands.json") : probeShape(context, id, path));
}
for (const id of modifiers.keys()) {
  if (!rows.has(rowKey("command", id))) add("command", id, "commands.json", unknown("commands.json"));
}
// Only the exact grammar shapes exercised by the runtime-vs-Java scenario tests receive runtime
// evidence: execute modifiers of every scenario line, and terminals the runtime evaluates itself
// rather than delegating to the fake host's native commands.
const runtimeEvidence = new Map<string, Set<string>>();
for (const { id, source, lines } of runtimeScenarioLines(root)) {
  for (const line of lines) {
    const parsed = context.parser.parse(line);
    if (!parsed.ok) throw new Error(`Scenario ${id}: cannot parse ${line}`);
    const shapes = matchedModifiers(context.parser.root, parsed.nodes);
    if (evaluatesInRuntime(toCommandIR(line, parsed.nodes))) {
      const shape = terminalShape(context.parser.root, parsed.nodes);
      if (!shape) throw new Error(`Scenario ${id}: missing command shape for ${line}`);
      shapes.push(shape);
    }
    for (const shape of shapes) {
      if (!rows.has(rowKey("command", shape))) throw new Error(`Scenario ${id}: shape ${shape} is not in the ledger`);
      runtimeEvidence.set(shape, (runtimeEvidence.get(shape) ?? new Set()).add(source));
    }
  }
}
for (const [shape, sources] of runtimeEvidence) {
  const row = rows.get(rowKey("command", shape))!;
  row.method = "runtime";
  row.implementation = "partial";
  row.loss = null;
  row.issue = null;
  row.evidence = { confidence: "measured", source: [...sources].sort().join(" / "),
    scope: "Compared with Java on a fake host (フェイクホストでの照合): concrete scenario inputs executed by the runtime and compared with Java's recorded state. BDS (#200, #102), other values and contexts unverified" };
}
for (const [family, registry] of Object.entries(registries) as [keyof typeof registries, string][]) {
  const entries = registryData["minecraft:" + registry]?.entries;
  if (!entries || !Object.keys(entries).length) throw new Error(`Missing or empty Java registry: ${registry}`);
  for (const id of Object.keys(entries)) add(family, id, `registries.json#minecraft:${registry}`, registryVerdict(family, id, context, { java, bedrock }));
}
// Loot conditions and advancement triggers the runtime evaluates itself (#582), and loot entries and functions (#894).
const loot = lootVerdicts(root, java, bedrock);
for (const [family, verdicts] of [["loot_condition", conditionVerdicts(root, java)], ["advancement_trigger", triggerVerdicts(root, java, bedrock)],
  ["loot_entry", loot.entries], ["loot_function", loot.functions]] as const) {
  for (const [id, verdict] of verdicts) {
    const row = rows.get(rowKey(family, id));
    if (row) Object.assign(row, verdict);
    // Older Java versions have conditions that left the registry.
    else if (id !== "minecraft:reference") throw new Error(`Runtime ${family} ${id} is not in the Java registry`);
  }
}
const jar = join(root, "servers", `java-${java}`, "versions", java, `server-${java}.jar`);
for (const [family, kind] of [["click", "Click"], ["hover", "Hover"]] as const) {
  for (const id of textActions(jar, kind)) {
    add(family, id, `${kind}Event$Action`, { method: "uninvestigated", implementation: "loss-only", loss: [`${family} action`], issue: null,
      evidence: { confidence: "unconfirmed", source: "packages/core/src/features/text/rawtext.ts", scope: "Rawtext conversion drops the event with a warning; UI replacement uninvestigated" } });
  }
}

const corpus = values.commands && values.definitions
  ? await attachCorpus(rows, { commands: values.commands, definitions: values.definitions }, context) : null;
const overrides = applyVerdicts(rows, values.verdicts ?? join(root, "docs/compatibility-verdicts.jsonl"));
const sorted = [...rows.keys()].sort().map(key => rows.get(key)!);
const jsonLines = (items: readonly unknown[]) => items.map(item => JSON.stringify(item) + "\n").join("");
const percent = (n: number, d: number) => d ? (100 * n / d).toFixed(2) + "%" : "—";
const showCount = (n: number | null) => n ?? "—";
const hasOutput = (row: Row) => row.implementation === "partial" || row.implementation === "output";
const md = (value: string) => value.replaceAll("|", "\\|");

function summary(): string {
  const lines = [
    "# 互換性台帳の集計",
    "",
    `Java ${java} / BDS ${bedrock} / Geyser \`${mappings.source.revision}\`。再生成手順と数値の範囲は [互換性台帳](compatibility-ledger.md)。`,
    "",
    "| 族 | 項目数 | 方式の内訳 | 台帳に対応づいた行・定義ファイル | 対応表・代表入力で出力ありと判定した項目の頻度比 | 書き換え器の出力行の割合 | 作品数 |",
    "| --- | ---: | --- | ---: | ---: | ---: | ---: |",
  ];
  const weighted = (group: Row[], field: "lines" | "definitions") => {
    const observed = group.filter(row => row.frequency?.[field] != null);
    const count = observed.reduce((sum, row) => sum + row.frequency![field]!, 0);
    const output = observed.filter(hasOutput).reduce((sum, row) => sum + row.frequency![field]!, 0);
    return { count: observed.length ? count : null, percent: percent(output, count) };
  };
  for (const family of [...new Set(sorted.map(row => row.family))]) {
    const group = sorted.filter(row => row.family === family);
    const countByMethod = methods.map(method => [method, group.filter(row => row.method === method).length] as const);
    const line = weighted(group, "lines");
    const definition = weighted(group, "definitions");
    const maps = corpus ? (corpus.familyMaps[family] ?? 0) : null;
    lines.push(`| ${family} | ${group.length} | ${countByMethod.filter(([, count]) => count).map(([m, count]) => `${m} ${count}`).join(" / ")} | ${showCount(line.count)} 行・${showCount(definition.count)} 定義 | ${line.percent === "—" ? definition.percent : line.percent} | ${corpus && family !== "command" && line.count !== null ? percent(corpus.familyOutput[family] ?? 0, line.count) : "—"} | ${showCount(maps)} |`);
  }
  lines.push("", "| 方式 | 全項目数 |", "| --- | ---: |");
  for (const method of methods) lines.push(`| ${method} | ${sorted.filter(row => row.method === method).length} |`);
  lines.push(`| 合計 | ${sorted.length} |`);

  if (corpus) {
    const t = corpus.commands;
    lines.push("", `入力があったアーカイブ ${corpus.archivesWithInput} 本、進捗・predicate・ルートテーブル定義 ${corpus.definitionFiles} ファイル。`,
      `全 ${t.total} 行のうち、版選択不能 ${t.unavailable}、範囲内で結果が異なる ${t.different}、マクロ ${t.macro}、構文不受理 ${t.invalid}、パース済みで形が対応づかない ${t.unmatched}。`,
      `形が対応づいた ${t.matched} 行で書き換え器が出力したのは ${t.output} 行（${percent(t.output, t.matched)}、全入力の ${percent(t.output, t.total)}）。うち警告付き ${t.outputWithWarnings} 行。`);
    for (const [field, label] of [["lines", "行数"], ["definitions", "定義ファイル数"]] as const) {
      lines.push("", `## 未調査の頻度上位20件（${label}）`, "", `| 族 | 項目 | ${label} | 作品数 |`, "| --- | --- | ---: | ---: |");
      const top = sorted.filter(row => row.method === "uninvestigated" && (row.frequency?.[field] ?? 0) > 0)
        .sort((a, b) => b.frequency![field]! - a.frequency![field]! || b.frequency!.maps - a.frequency!.maps).slice(0, 20);
      for (const row of top) lines.push(`| ${row.family} | \`${md(row.id)}\` | ${row.frequency![field]} | ${row.frequency!.maps} |`);
    }
  }
  return lines.join("\n") + "\n";
}

function diff(previous: string) {
  const old = new Map<string, Row>();
  const oldRows: Row[] = [];
  for (const line of readFileSync(previous, "utf8").split("\n").filter(Boolean)) {
    const row = JSON.parse(line) as Row;
    const key = rowKey(row.family, row.id);
    if (old.has(key)) throw new Error("Duplicate item in previous ledger");
    old.set(key, row);
    oldRows.push(row);
  }
  const verdict = ({ method, implementation, loss, issue, evidence }: Row): Verdict => ({ method, implementation, loss, issue, evidence });
  const added: string[] = [];
  const removed = [...old.keys()].filter(key => !rows.has(key)).sort();
  const changed: { key: string; before: Verdict; after: Verdict }[] = [];
  for (const row of sorted) {
    const key = rowKey(row.family, row.id);
    const before = old.get(key);
    if (!before) added.push(key);
    else if (JSON.stringify(verdict(before)) !== JSON.stringify(verdict(row))) changed.push({ key, before: verdict(before), after: verdict(row) });
  }
  return { added, removed, changed, confidenceDrops: findConfidenceDrops(oldRows, sorted) };
}

const changes = { ...(values.previous ? diff(values.previous) : { added: [], removed: [], changed: [], confidenceDrops: [] }), overrides };
mkdirSync(values.out, { recursive: true });
writeFileSync(join(values.out, "compatibility.jsonl"), jsonLines(sorted));
writeFileSync(join(values.out, "compatibility-summary.md"), summary());
writeFileSync(join(values.out, "compatibility-sources.json"), JSON.stringify({
  schemaVersion: 1, java: versions.java, bedrock: versions.bedrock, geyser: mappings.source, corpus,
}, null, 2) + "\n");
writeFileSync(join(values.out, "compatibility-diff.json"), JSON.stringify(changes, null, 2) + "\n");
if (!values["allow-confidence-drop"] && changes.confidenceDrops.length > 0) {
  throw new Error(formatConfidenceDropError(changes.confidenceDrops));
}
