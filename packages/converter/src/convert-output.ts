import { execFileSync } from "node:child_process";
import { closeSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { selectCommandGrammar, type MappingTables } from "@je2be/core";
import { writeWorldZip } from "./zip.ts";
import { convertWorld, type ConvertReport } from "./convert.ts";
import { runtimeHostBundleProblem } from "./runtime-host-bundle.ts";
import { GEYSER_SOURCE } from "./geyser-source.ts";
import { collectWarnings, describeScope, renderMarkdownReport, type ReportContext } from "./convert-report.ts";
import { fixedJavaDataVersion, loadJavaGrammars } from "./java-grammars.ts";
import { localPathRemover } from "./local-paths.ts";
import { missingGrammarGuidance } from "./grammar-guidance.ts";
import { overriddenGrammarVersion } from "./world-grammar.ts";
import { mappingNoticeFiles } from "./license-notices.ts";
import { resolveJava } from "./java-runtime.ts";
import { JavaWorld } from "./java-world.ts";
import { stageTier3Rewrites } from "./tier3-rewrites.ts";
import { assertPlainWorldTree, copyOpenFile, copyWorldTree } from "./world-copy.ts";
import { extractWorldZip } from "./world-zip.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const inside = (parent: string, child: string): boolean => { const r = relative(parent, child); return r === "" || (!r.startsWith(".." + sep) && r !== ".." && !isAbsolute(r)); };

/** 出力親は既存に限定し、シンボリックリンク経由で入力内へ書く場合も拒否する。 */
export function checkedOutputPaths(input: string, output: string, report?: string) {
  const source = realpathSync(input);
  const canonical = (path: string): string => join(realpathSync(dirname(resolve(path))), basename(path));
  const target = canonical(output);
  const reportPath = canonical(report ?? `${target}.report.json`);
  const markdownPath = reportPath.toLowerCase().endsWith(".json") ? `${reportPath.slice(0, -5)}.md` : `${reportPath}.md`;
  for (const path of [target, reportPath, markdownPath]) {
    if (existsSync(path)) throw new Error(`出力が既にあります: ${path}`);
    if (inside(source, path) || inside(path, source)) throw new Error("出力・レポートは入力ワールドと重ならない場所に指定してください");
  }
  for (const path of [reportPath, markdownPath]) if (target === path || inside(target, path) || inside(path, target)) throw new Error("出力とレポートのパスが重なっています");
  return { source, target, reportPath, markdownPath };
}

/** 変換器の版。リポジトリのコミットで示す。 */
function converterVersion(): string {
  try {
    const commit = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return `git ${commit}${dirty ? "（未コミットの変更あり）" : ""}`;
  } catch { return "不明（git のコミットを取得できない）"; }
}

export function packageMcworld(world: string, output: string): void {
  if (existsSync(output)) throw new Error("archive output exists");
  writeWorldZip(world, output);
}

/**
 * 完成したアーカイブを target に置く。既存のファイルは上書きせず EEXIST で失敗する。
 * ハードリンクできない出力先では排他作成したファイルへ写す（#837）。非対応を示すエラーコードは OS とファイルシステムで
 * 異なるため列挙せず、EEXIST 以外はすべて写しを試す。出力先そのものに書けない場合は、写しの側がその原因で失敗する。
 */
export function publishArchive(archive: string, target: string): void {
  try {
    linkSync(archive, target);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw error;
  }
  const from = openSync(archive, "r");
  try {
    const to = openSync(target, "wx");
    try {
      try { copyOpenFile(from, to); } finally { closeSync(to); }
    } catch (error) {
      rmSync(target, { force: true }); // ここで作った書きかけだけを消す。
      throw error;
    }
  } finally { closeSync(from); }
}

/** CLI の標準出力用。診断は理由ごとの件数だけにし、全件は report のファイルに残す（#784）。 */
function summarizeDatapacks({ diagnostics, ...rest }: ConvertReport["datapacks"]) {
  const reasons: Record<string, number> = {};
  for (const { reason } of diagnostics) reasons[reason] = (reasons[reason] ?? 0) + 1;
  return { ...rest, diagnostics: { total: diagnostics.length, reasons } };
}

/** 出力先を省略したときの .mcworld。入力の隣に、ZIP の名前（拡張子なし）かワールドのディレクトリの名前で作る。 */
export function defaultOutputPath(input: string): string {
  const path = resolve(input);
  return join(dirname(path), `${statSync(path).isFile() ? basename(path).replace(/\.zip$/i, "") : basename(path)}.mcworld`);
}

/** CLI用。ワールドのディレクトリか配布 ZIP を受け取り、原本をコピーして変換し、レポートと新規の出力だけを作る。 */
export function convertOutput(input: string, output: string = defaultOutputPath(input), flags: Record<string, string> = {}) {
  const { source, target, reportPath, markdownPath } = checkedOutputPaths(input, output, flags.report);
  // level.dat を読む前に、入力ワールド内のシンボリックリンク・特殊ファイルを辿らずに拒否し、件数・総量の上限も確かめる（#626、#837）。
  // 配布 ZIP の中身は、展開するときに同じ上限で確かめる（#911）。
  const isZip = statSync(source).isFile();
  if (!isZip) assertPlainWorldTree(source);
  const runtimeProblem = runtimeHostBundleProblem();
  if (runtimeProblem) throw new Error(runtimeProblem);
  const config = JSON.parse(readFileSync(join(root, "tools", "servers.json"), "utf8")) as { java: { version: string }; chunker: { version: string } };
  const work = mkdtempSync(join(dirname(target), ".je2be-output-"));
  let ownsTarget = false;
  let ownsReport = false;
  let ownsMarkdown = false;
  try {
    const stagedInput = join(work, "java");
    if (isZip) extractWorldZip(source, stagedInput);
    const dataVersion = new JavaWorld(isZip ? stagedInput : source).dataVersion();
    let commands = flags.commands;
    if (!commands) {
      const selected = selectCommandGrammar(loadJavaGrammars(), { ...(dataVersion === undefined ? {} : { dataVersion }) });
      if (!selected.ok) throw new Error(missingGrammarGuidance({ dataVersion }));
      commands = selected.grammar.commandsPath;
    }
    const java = resolveJava({ explicit: flags.java });
    const chunkerJar = flags.chunker ?? join(root, "servers", "tools", `chunker-cli-${config.chunker.version}.jar`);
    const blocks = flags.blocks ?? join(root, "servers", `reports-${config.java.version}`, "reports", "blocks.json");
    const mappings = flags.mappings ?? join(root, "servers", "mappings", "mappings.json");
    const licenses = mappingNoticeFiles(mappings).map(file => file.source);
    for (const file of [chunkerJar, commands, blocks, mappings, ...licenses]) if (!existsSync(file)) throw new Error(`必要な資材がありません: ${file}。npm run setup:converter -- --accept-mojang-eula で用意してください（Minecraft EULA への同意が必要。docs/setup.md）`);
    if (flags.commands && !overriddenGrammarVersion(loadJavaGrammars(), dataVersion, flags.commands)) {
      throw new Error(`--commands の文法を DataVersion ${dataVersion} のワールドに使えません。${missingGrammarGuidance({ dataVersion })}`);
    }
    const overrides = { ...(flags.commands && { commandsJson: flags.commands }), ...(flags.blocks && { blocksJson: flags.blocks }) };
    const mappingData = JSON.parse(readFileSync(mappings, "utf8")) as MappingTables;
    if (mappingData.source?.repository !== GEYSER_SOURCE.repository || mappingData.source?.revision !== GEYSER_SOURCE.revision) {
      const actual = `${mappingData.source?.repository ?? "不明"}@${mappingData.source?.revision ?? "不明"}`;
      throw new Error(`Geyser の対応表（${mappings}）が変換器の固定版と一致しません（期待 ${GEYSER_SOURCE.repository}@${GEYSER_SOURCE.revision}、実際 ${actual}）。` +
        "変換器の更新で固定版が変わった可能性があります。npm run setup:converter -- --accept-mojang-eula（開発環境では npm run setup:mappings）を再実行して作り直してください");
    }
    if (!isZip) copyWorldTree(source, stagedInput);
    const world = join(work, "bedrock");
    // 作業コピーは使い捨てなので、convertWorld に2回目の全体コピーをさせない。
    const options = { java, chunkerJar, ownedInput: true, rewrite: { commandsJson: commands, blocksJson: blocks, mappingsJson: mappings, overrides } };
    const staged = flags.rewrites ? stageTier3Rewrites(stagedInput, work, realpathSync(flags.rewrites), options) : undefined;
    const converted = convertWorld(staged?.source ?? stagedInput, world, staged ? { ...options, bedrockRewrites: staged.bedrock } : options);
    if (staged) converted.rewrites = staged.rewrites;
    // 読み込みの失敗の理由などに入るパスを除く。レポートは公開の Issue に添えられる（#1310）。
    const bundle = flags.rewrites && [resolve(flags.rewrites), realpathSync(flags.rewrites)];
    const report = localPathRemover([
      staged?.source ?? stagedInput, stagedInput, work, source, ...(bundle || []),
      ...[resolve(input), source, resolve(output), target, reportPath, resolve(chunkerJar), resolve(commands), resolve(blocks), resolve(mappings)].map(path => dirname(path)),
      root, homedir(), tmpdir(),
    ])(converted);
    const context: ReportContext = { ...(dataVersion === undefined ? {} : { dataVersion }), converterVersion: converterVersion(),
      chunkerVersion: config.chunker.version, mappingJavaVersion: config.java.version, mappingDataVersion: fixedJavaDataVersion };
    const warnings = collectWarnings(report);
    const scope = describeScope(report, context);
    const fullReport = { schemaVersion: 1, status: "partial", input: basename(source), output: basename(target), markdown: basename(markdownPath), dataVersion,
      converterVersion: context.converterVersion, clientVerification: "not-performed", clearConfirmed: false,
      processed: scope.processed, limitations: scope.notChecked, ...report, warnings };
    writeFileSync(reportPath, JSON.stringify(fullReport, null, 2) + "\n", { flag: "wx" });
    ownsReport = true;
    writeFileSync(markdownPath, renderMarkdownReport(report, warnings, context), { flag: "wx" });
    ownsMarkdown = true;
    if (target.toLowerCase().endsWith(".mcworld")) {
      const archive = join(work, "output.mcworld");
      packageMcworld(world, archive);
      publishArchive(archive, target);
      ownsTarget = true;
    } else {
      mkdirSync(target); // 既存ディレクトリも拒否する。作った空のディレクトリへ中身を移す。
      ownsTarget = true;
      for (const name of readdirSync(world)) renameSync(join(world, name), join(target, name));
    }
    return { output: target, report: reportPath, markdown: markdownPath, status: fullReport.status, clientVerification: fullReport.clientVerification, clearConfirmed: false,
      scores: report.scores, storage: report.storage, entities: report.entities, datapacks: summarizeDatapacks(report.datapacks), commands: report.commands?.counts, limitations: fullReport.limitations };
  } catch (error) {
    if (ownsTarget) rmSync(target, { recursive: true, force: true });
    if (ownsReport) rmSync(reportPath, { force: true });
    if (ownsMarkdown) rmSync(markdownPath, { force: true });
    throw error;
  } finally { rmSync(work, { recursive: true, force: true }); }
}
