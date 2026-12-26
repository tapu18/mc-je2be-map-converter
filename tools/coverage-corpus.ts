import { coverageProfile, runtimeCommandBreakdown, runtimeDefinitionCoverage, runtimeReasons, isStage1, ownersCheckedOn, type RuntimeFailureShape, type RuntimeReason } from "./runtime-coverage.ts";
import { corpusContext, type CorpusVersion } from "./corpus-grammar.ts";
// dump_commands.py のJSONLを読む。出力は集計値と文法上の型だけ。
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CommandParser, selectCommandGrammar, type RewriteContext } from "@je2be/core";
import { loadJavaGrammars, loadGrammarTree, uninstalledGrammarWarning, loadRewriteContext, staticCommandCoverage, type StaticStatus, type PlannedRoute, type JavaGrammarInstallation } from "@je2be/converter";

const parseRow = (line: string): unknown => {
  try { return JSON.parse(line); } catch { throw Error("invalid corpus JSON (details withheld)"); }
};
/** The breakdown axes: each row counts once per axis (modifiers: once per distinct head in the row). */
const axes = {at: "拒否箇所", command: "末尾命令", modifier: "修飾子"} as const;
type Axis = keyof typeof axes;
type Shapes = Map<RuntimeReason, Map<Axis, Map<string, {lines: number; maps: Set<number>}>>>;
const UNPARSED = "（パース前に判定、形なし）";
function addShape(shapes: Shapes, reason: RuntimeReason, map: number, shape: RuntimeFailureShape | undefined): void {
  const at = [shape?.rejection, shape?.at].filter(s => s !== undefined).join(": ") || "（箇所なし）";
  // Rows rejected before parsing have no shape: one row under the first axis is enough.
  const keys: [Axis, string][] = shape ? [
    ["at", at],
    ["command", shape.command ?? "（run なしの execute）"],
    ...[...new Set(shape.modifiers.length ? shape.modifiers : ["（修飾子なし）"])].map((m): [Axis, string] => ["modifier", m]),
  ] : [["at", UNPARSED]];
  const byAxis = shapes.get(reason) ?? new Map();
  shapes.set(reason, byAxis);
  for (const [axis, key] of keys) {
    const forms = byAxis.get(axis) ?? new Map();
    byAxis.set(axis, forms);
    const tally = forms.get(key) ?? {lines: 0, maps: new Set<number>()};
    forms.set(key, tally); tally.lines++; tally.maps.add(map);
  }
}
const ownership = (reason: RuntimeReason) => {
  const [, stage, owner]: readonly [string, number, number | string] = runtimeReasons[reason];
  if (typeof owner === "string") return owner;
  return owner ? `段階${stage} / #${owner}` : "受け持ちなし（Issue 化対象）";
};
const stage1Count = (reasons: ReadonlyMap<RuntimeReason, number>) => [...reasons].reduce((n, [reason, count]) => n + (isStage1(reason) ? count : 0), 0);
export type CorpusOptions = {
  /** Print the top N shapes per unsupported reason and axis (#611). */
  breakdown?: number;
};
export function reportCorpus(input: string, definitionsInput: string | undefined, grammars: JavaGrammarInstallation[], base: RewriteContext, fixedVersion: string, options: CorpusOptions = {}): void {
  const contexts = new Map<string, RewriteContext>();
  const statuses: StaticStatus[] = ["unchanged", "rewritten", "unsupported", "invalid", "macro", "unavailable"];
  const routes: PlannedRoute[] = ["native-candidate", "runtime-required", "unresolved"];
  const empty = () => ({ total: 0, warnings: 0, core: 0, host: 0, reasons: new Map<RuntimeReason, number>(), statuses: Object.fromEntries(statuses.map(s => [s, 0])) as Record<StaticStatus, number>, routes: Object.fromEntries(routes.map(s => [s, 0])) as Record<PlannedRoute, number> });
  const all = empty();
  const differences = new Map<string, number>();
  const byMap = new Map<number, ReturnType<typeof empty>>();
  const bySource = new Map<string, ReturnType<typeof empty>>();
  const patterns = new Map<string, { cb: number; fn: number }>();
  const shapes: Shapes = new Map();
  const reasonMaps = new Map<RuntimeReason, Set<number>>();
  for (const line of readFileSync(input, "utf8").split("\n").filter(s => s.trim())) {
    const row = parseRow(line) as { map: number; source: "cb" | "fn"; cmd: string } & CorpusVersion;
    if (!Number.isSafeInteger(row.map) || !["cb", "fn"].includes(row.source) || typeof row.cmd !== "string") throw new Error("invalid corpus row");
    const chosen = corpusContext(row, row.cmd, grammars, base, contexts);
    const context = chosen.context;
    const verdict = staticCommandCoverage(row.cmd, row.source, context);
    const {verdict: runtime, shape} = runtimeCommandBreakdown(row.cmd, context, coverageProfile(row.source));
    if (!runtime.handled) {
      reasonMaps.set(runtime.reason, (reasonMaps.get(runtime.reason) ?? new Set()).add(row.map));
      if (options.breakdown) addShape(shapes, runtime.reason, row.map, shape);
    }
    if (chosen.different && verdict.status !== "macro") {
      for (const key of ["全体", row.source, `map-${row.map}`]) differences.set(key, (differences.get(key) ?? 0) + 1);
    }
    if (!byMap.has(row.map)) byMap.set(row.map, empty());
    if (!bySource.has(row.source)) bySource.set(row.source, empty());
    for (const tally of [all, byMap.get(row.map)!, bySource.get(row.source)!]) {
      if (runtime.handled) tally[runtime.route]++;
      else tally.reasons.set(runtime.reason, (tally.reasons.get(runtime.reason) ?? 0) + 1);
      tally.total++; tally.statuses[verdict.status]++; tally.routes[verdict.route]++;
      if (verdict.warnings) tally.warnings++;
    }
    if (verdict.pattern) { const count = patterns.get(verdict.pattern) ?? { cb: 0, fn: 0 }; count[row.source]++; patterns.set(verdict.pattern, count); }
  }
  const percent = (n: number, d: number) => d ? `${(100 * n / d).toFixed(2)}%` : "-";
  console.log("静的な行単位の出力可否。実行成功・チェーンの出力可否・クリア可能性ではない。ランタイムの受け手の有無は別表。\n");
  console.log(`ID対応とブロック既定値は固定JE ${fixedVersion} の資材を使用。旧版のID・状態との差は未対応に含み得る。\n`);
  console.log("| 区分 | 行数 | 無変更で出力 | 書換で出力 | 未対応 | 構文不受理 | マクロ | 文法なし | 範囲内で結果が異なる | パース成功率 | 出力可能率 | 警告あり |\n| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const [label, t] of [["全体", all], ...bySource, ...[...byMap].sort(([a], [b]) => a - b).map(([n, t]) => [`map-${n}`, t])] as [string, ReturnType<typeof empty>][]) {
    const s = t.statuses; const parsed = s.unchanged + s.rewritten + s.unsupported;
    console.log(`| ${label} | ${t.total} | ${s.unchanged} | ${s.rewritten} | ${s.unsupported} | ${s.invalid} | ${s.macro} | ${s.unavailable - (differences.get(label) ?? 0)} | ${differences.get(label) ?? 0} | ${percent(parsed, parsed + s.invalid)} | ${percent(s.unchanged + s.rewritten, t.total)} | ${t.warnings} |`);
  }
  console.log("\n設計上の経路（別集計、全行を分母）。関数は出力可能な行もランタイムへ。CBのnativeはチェーン確認前の候補。\n\n| 経路 | 行数 | 全行比 |\n| --- | ---: | ---: |");
  for (const route of routes) console.log(`| ${route} | ${all.routes[route]} | ${percent(all.routes[route], all.total)} |`);
  console.log("\n未対応の型（上位25、重複を除かず行数で集計。引数の値は掲載しない）\n\n| 型 | CB | 関数 | 合計 |\n| --- | ---: | ---: | ---: |");
  for (const [pattern, count] of [...patterns].sort(([, a], [, b]) => b.cb + b.fn - a.cb - a.fn).slice(0, 25)) console.log(`| \`${pattern.replaceAll("|", "\\|")}\` | ${count.cb} | ${count.fn} | ${count.cb + count.fn} |`);

  const maps = [...byMap].sort(([a], [b]) => a - b);
  console.log(`\nランタイムの受け手（全行を分母。実行成功・意味の一致を保証しない。関数の参照先や動的な値は未検証）。受け持ちは ${ownersCheckedOn} の open Issue 対応表。\n`);
  console.log("| 作品 | 行数 | 中核 | ホスト委譲 | 扱える割合 | 扱えない行 | うち段階1の受け持ち | 段階1の割合 |\n| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const [n, t] of maps) console.log(`| map-${n} | ${t.total} | ${t.core} | ${t.host} | ${percent(t.core + t.host, t.total)} | ${t.total - t.core - t.host} | ${stage1Count(t.reasons)} | ${percent(stage1Count(t.reasons), t.total)} |`);
  // The closing measure of stage 1 (#900): unsupported rows that an open stage 1 issue owns.
  const stage1 = [...all.reasons].filter(([reason]) => isStage1(reason)).sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  const affected = maps.filter(([, t]) => stage1Count(t.reasons)).length;
  console.log(`\n段階1が受け持つ型の未対応：${stage1Count(all.reasons)} 行（全 ${all.total} 行の ${percent(stage1Count(all.reasons), all.total)}）・${affected} 作品（全 ${maps.length} 作品）\n\n| 理由 | 受け持ち | 行数 | 作品数 |\n| --- | --- | ---: | ---: |`);
  for (const [reason, count] of stage1) console.log(`| ${runtimeReasons[reason][0]} | ${ownership(reason)} | ${count} | ${reasonMaps.get(reason)?.size ?? 0} |`);
  console.log("\n扱えない行の主理由（各行1件、判定順の先頭。受け持ちなしは Issue 化対象）\n\n| 作品 | 理由 | 受け持ち | 行数 |\n| --- | --- | --- | ---: |");
  for (const [n, t] of maps) for (const [reason, count] of [...t.reasons].sort(([a], [b]) => a.localeCompare(b))) {
    console.log(`| map-${n} | ${runtimeReasons[reason][0]} | ${ownership(reason)} | ${count} |`);
  }
  if (!definitionsInput) console.log("\n定義は未集計。第2引数に dump_commands.py --definitions の JSONL を指定する（0件とは扱わない）。");
  else {
    const definitions = new Map<number, {total: number; unsupported: number; stage1: number; reasons: Map<RuntimeReason, number>}>();
    for (const [n] of maps) definitions.set(n, {total: 0, unsupported: 0, stage1: 0, reasons: new Map()});
    for (const line of readFileSync(definitionsInput, "utf8").split("\n").filter(s => s.trim())) {
      const row = parseRow(line) as {map: number; source: "predicate" | "advancement"; definition: unknown} & CorpusVersion;
      if (!Number.isSafeInteger(row.map) || !["predicate", "advancement"].includes(row.source)) throw Error("invalid definition row");
      // Definitions do not have command syntax: choose the source grammar directly.
      const selected = selectCommandGrammar(grammars, {
        ...(row.dataVersion == null ? {} : {dataVersion: row.dataVersion}),
        ...(row.packFormatRange == null ? {} : {packFormatRange: row.packFormatRange}),
      });
      let context = selected.ok ? contexts.get(selected.grammar.version) : undefined;
      if (selected.ok && !context) {
        context = {...base, parser: new CommandParser(loadGrammarTree(selected.grammar), selected.grammar), sourceVersion: selected.grammar.version};
        contexts.set(selected.grammar.version, context);
      }
      const reasons: RuntimeReason[] = context ? runtimeDefinitionCoverage(row.source, row.definition, context) : ["grammar"];
      const tally = definitions.get(row.map) ?? {total: 0, unsupported: 0, stage1: 0, reasons: new Map<RuntimeReason, number>()};
      definitions.set(row.map, tally); tally.total++;
      if (reasons.length) tally.unsupported++;
      if (reasons.some(isStage1)) tally.stage1++;
      for (const reason of new Set(reasons)) tally.reasons.set(reason, (tally.reasons.get(reason) ?? 0) + 1);
    }
    console.log("\n定義（predicate・進捗、行数とは別の分母。版が読むファイルを各1件、パック有効化・パック間の上書き・参照解決は未検証）\n\n| 作品 | 定義数 | 評価できない定義 | うち段階1の受け持ち |\n| --- | ---: | ---: | ---: |");
    for (const [n, t] of [...definitions].sort(([a], [b]) => a - b)) console.log(`| map-${n} | ${t.total} | ${t.unsupported} | ${t.stage1} |`);
    console.log("\n| 作品 | 定義の理由 | 受け持ち | 件数 |\n| --- | --- | --- | ---: |");
    for (const [n, t] of [...definitions].sort(([a], [b]) => a - b)) for (const [reason, count] of [...t.reasons].sort(([a], [b]) => a.localeCompare(b))) console.log(`| map-${n} | ${runtimeReasons[reason][0]} | ${ownership(reason)} | ${count} |`);
  }

  if (options.breakdown) {
    const top = options.breakdown;
    const reasons = [...all.reasons].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
    console.log(`\n扱えない行の理由ごとの内訳（--breakdown、各軸の上位${top}。公式文法のリテラル・引数型・セレクタ種別だけで、値・名前は出さない）\n`);
    console.log("| 理由 | 受け持ち | 行数 | 作品数 |\n| --- | --- | ---: | ---: |");
    for (const [reason, count] of reasons) console.log(`| ${runtimeReasons[reason][0]} | ${ownership(reason)} | ${count} | ${reasonMaps.get(reason)?.size ?? 0} |`);
    console.log("\n拒否箇所は失敗した execute ステップか末尾命令（ランタイムの拒否種別があれば前置）。修飾子は1行に同じ形が複数あっても1回。\n");
    console.log("| 理由 | 軸 | 形 | 行数 | 作品数 |\n| --- | --- | --- | ---: | ---: |");
    const cell = (text: string) => `\`${text.replaceAll("|", "\\|")}\``;
    for (const [reason] of reasons) for (const axis of Object.keys(axes) as Axis[]) {
      const forms = [...shapes.get(reason)?.get(axis) ?? []].sort(([a, x], [b, y]) => y.lines - x.lines || y.maps.size - x.maps.size || a.localeCompare(b));
      for (const [form, tally] of forms.slice(0, top)) console.log(`| ${runtimeReasons[reason][0]} | ${axes[axis]} | ${cell(form)} | ${tally.lines} | ${tally.maps.size} |`);
      if (forms.length > top) console.log(`| ${runtimeReasons[reason][0]} | ${axes[axis]} | 他 ${forms.length - top} 形 | ${forms.slice(top).reduce((n, [, t]) => n + t.lines, 0)} | - |`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const usage = "usage: node tools/coverage-corpus.ts <commands.jsonl> [definitions.jsonl] [--breakdown[=N]]";
  const flags = process.argv.slice(2).filter(a => a.startsWith("--"));
  const [input, definitionsInput] = process.argv.slice(2).filter(a => !a.startsWith("--"));
  const options: CorpusOptions = {};
  for (const flag of flags) {
    const match = /^--breakdown(?:=(\d+))?$/.exec(flag);
    if (!match) throw new Error(usage);
    options.breakdown = match[1] ? Number(match[1]) : 10;
    if (!options.breakdown) throw new Error(usage);
  }
  if (!input) throw new Error(usage);
  const grammars = loadJavaGrammars();
  const uninstalled = uninstalledGrammarWarning(grammars);
  if (uninstalled) console.error(uninstalled);
  if (!grammars.length) throw new Error("npm run setup:grammars を実行する");
  // ID対応表は固定JEのレポートと一組。文法と版別の変換判定には各入力の版を使う。
  const fixed = JSON.parse(readFileSync(new URL("./servers.json", import.meta.url), "utf8")) as { java: { version: string } };
  const root = fileURLToPath(new URL("../", import.meta.url));
  const base = loadRewriteContext({ commandsJson: `${root}servers/reports-${fixed.java.version}/reports/commands.json`,
    blocksJson: `${root}servers/reports-${fixed.java.version}/reports/blocks.json`, mappingsJson: `${root}servers/mappings/mappings.json` }, "snbt");
  reportCorpus(input, definitionsInput, grammars, base, fixed.java.version, options);
}
