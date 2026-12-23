// 所有者の実クライアント確認に渡すワールド一式を作り、BDS で起動を確かめる（#1277、docs/output-validation.md）。
//
//   node tools/handoff-worlds.ts --map map-01=<配布ZIP|Javaワールド> --map map-03=<…> --rewrites map-03=<書き直しのディレクトリ> [--out <新しいディレクトリ>]
//
// 出力先（既定 ~/.local/share/silkport/handoff/<日付>-<コミット>/）に、代表マップ・独自クラフトの確認用ワールド・指定した配布マップの
// .mcworld と変換レポート、BDS での観測（smoke:corpus と同じ）、SHA-256 を置く。配布マップの入力名は出力に書かない（仮名だけ）。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { paths, repoRoot } from "../packages/bridge/src/paths.ts";
import { DirLock } from "../packages/bridge/src/resources.ts";
import { acquireServerTestLock } from "../packages/bridge/src/server-test-lock.ts";
import { observe, prepareBedrockDir, type Observation } from "./smoke-corpus.ts";

interface Report {
  warnings: { code: string; severity: string }[];
  rewrites?: { id: string; status: string; reason?: string }[];
}
interface WorldSummary {
  name: string;
  file: string;
  sha256: string;
  bytes: number;
  warnings: { bySeverity: Record<string, number>; byCode: Record<string, number> };
  rewrites: { id: string; status: string; reason?: string }[];
  bedrock: Observation & { failedLineCount: { load: number; tick: number } };
  ok: boolean;
}

const label = /^[a-z0-9][a-z0-9-]*$/;

function pairs(values: string[] | undefined, option: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const value of values ?? []) {
    const at = value.indexOf("=");
    const name = value.slice(0, at), path = value.slice(at + 1);
    if (at < 1 || !label.test(name) || !path || result.has(name)) throw new Error(`--${option} は <仮名>=<パス> の形で、仮名は英小文字・数字・ハイフン: ${option}`);
    if (!existsSync(path)) throw new Error(`--${option} ${name} の入力がありません`);
    result.set(name, resolve(path));
  }
  return result;
}

function commit(): { short: string; dirty: boolean } {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trim();
  return { short: git("rev-parse", "--short=7", "HEAD"), dirty: git("status", "--porcelain", "--untracked-files=no") !== "" };
}

const count = (values: string[]) => values.reduce<Record<string, number>>((all, one) => ({ ...all, [one]: (all[one] ?? 0) + 1 }), {});
const sorted = (counts: Record<string, number>) => Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a < b ? -1 : 1));
const lines = (groups: Observation["failedLines"]["load"]) =>
  Object.values(groups).flatMap((group) => Object.values(group)).reduce((n, item) => n + item.lines, 0);

function run(command: string, args: string[], env: NodeJS.ProcessEnv = {}): void {
  execFileSync(command, args, { cwd: repoRoot, stdio: "inherit", env: { ...process.env, ...env } });
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: {
    map: { type: "string", multiple: true }, rewrites: { type: "string", multiple: true },
    out: { type: "string" }, ticks: { type: "string", default: "600" },
  } });
  const maps = pairs(values.map, "map");
  const rewrites = pairs(values.rewrites, "rewrites");
  for (const name of rewrites.keys()) if (!maps.has(name)) throw new Error(`--rewrites ${name} に対応する --map がありません`);
  for (const name of ["representative-map", "crafting-recipes"]) if (maps.has(name)) throw new Error(`仮名 ${name} は使えません`);
  const ticks = Number(values.ticks);
  if (!/^\d+$/.test(values.ticks) || ticks < 1 || ticks > 72_000) throw new Error("--ticks は 1〜72000");

  const head = commit();
  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const out = resolve(values.out ?? join(homedir(), ".local/share/silkport/handoff", `${date}-${head.short}${head.dirty ? "-dirty" : ""}`));
  const inside = relative(repoRoot, out);
  if (!inside.startsWith("..") && !isAbsolute(inside)) throw new Error("出力先はリポジトリの外にしてください（配布マップの変換結果を git に入れないため）");
  for (const input of maps.values()) {
    const overlap = relative(input, out);
    if (!overlap.startsWith("..") && !isAbsolute(overlap)) throw new Error("出力先が入力の中にあります");
  }
  mkdirSync(dirname(out), { recursive: true });
  mkdirSync(out, { mode: 0o700 });
  console.log(`出力先: ${out}（コミット ${head.short}${head.dirty ? "、未コミットの変更あり" : ""}）`);

  // 1. 独自クラフトの確認用ワールド（#1096）。テストが Java で記録・BDS で照合した後に、同じ Java ワールドを CLI で変換して残す。
  //    vitest は自分で実サーバーのロックを取るため、ここではロックを持たずに呼ぶ。
  run("npx", ["vitest", "run", "--config", "vitest.servers.config.ts", "poc/crafting-recipes/converted-world.servers.test.ts"],
    { JE2BE_ACCEPTANCE_ARTIFACTS: out });

  const releaseLock = await acquireServerTestLock();
  const bdsLock = new DirLock(paths.bedrockServer);
  const temp = mkdtempSync(join(tmpdir(), "je2be-handoff-"));
  try {
    // 2. 代表マップ（#421）。Java で初期状態を組んで変換する。照合は走らせない。
    run(process.execPath, ["packages/bridge/src/representative-map/main.ts", "--export", join(out, "representative-map.mcworld")]);

    // 3. 配布マップ（#901）。利用者と同じ CLI で変換する。
    for (const [name, input] of maps) {
      const args = ["packages/converter/src/cli.ts", "convert", input, "--out", join(out, `${name}.mcworld`)];
      const dir = rewrites.get(name);
      if (dir) args.push("--rewrites", dir);
      // 入力のパスは標準出力の要約に出るため、ログとして残さない
      execFileSync(process.execPath, args, { cwd: repoRoot, stdio: ["ignore", "ignore", "inherit"],
        env: { ...process.env, JAVA_TOOL_OPTIONS: "-Xmx2g", JDK_JAVA_OPTIONS: "", _JAVA_OPTIONS: "" } });
      console.log(`${name}: 変換しました`);
    }

    // 4. 4 つとも BDS で、パックの初期化・#minecraft:load・ticks tick を観測する（smoke:corpus と同じ観測）。
    bdsLock.acquire();
    const bdsDir = join(temp, "bds");
    prepareBedrockDir(bdsDir);
    const worlds: WorldSummary[] = [];
    for (const name of ["representative-map", "crafting-recipes", ...maps.keys()]) {
      const file = `${name}.mcworld`;
      const archive = join(out, file);
      const bytes = readFileSync(archive);
      const report = JSON.parse(readFileSync(`${archive}.report.json`, "utf8")) as Report;
      const world = join(temp, name);
      execFileSync("python3", ["-I", "-c", "import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])", archive, world]);
      const bedrock = await observe(world, bdsDir, ticks);
      const failedLineCount = { load: lines(bedrock.failedLines.load), tick: lines(bedrock.failedLines.tick) };
      const summary: WorldSummary = {
        name, file, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length,
        warnings: { bySeverity: sorted(count(report.warnings.map((w) => w.severity))), byCode: sorted(count(report.warnings.map((w) => w.code))) },
        rewrites: (report.rewrites ?? []).map(({ id, status, reason }) => ({ id, status, ...(reason && { reason }) })),
        bedrock: { ...bedrock, failedLineCount },
        ok: bedrock.loaded && bedrock.packStarted && bedrock.loadCompleted && bedrock.observationCompleted
          && Object.values(bedrock.errors).every((codes) => !codes.INITIALIZATION_FAILED && !codes.TICK_STOPPED)
          && (report.rewrites ?? []).every((one) => one.status === "adopted"),
      };
      worlds.push(summary);
      console.log(`${name}: BDS 起動 ${bedrock.loaded}、パック ${bedrock.packStarted}、load ${bedrock.loadCompleted}、${bedrock.ticks ?? "—"} tick、失敗行 load ${failedLineCount.load}・tick ${failedLineCount.tick}、書き直し ${summary.rewrites.map((r) => `${r.id}=${r.status}`).join(" ") || "なし"}`);
    }

    const result = { schemaVersion: 1, commit: head.short, dirty: head.dirty, createdAt: new Date().toISOString(), ticks, worlds };
    writeFileSync(join(out, "handoff.json"), JSON.stringify(result, null, 2) + "\n");
    writeFileSync(join(out, "SHA256SUMS"), worlds.map((w) => `${w.sha256}  ${w.file}\n`).join(""));
    writeFileSync(join(out, "handoff.md"), markdown(result));
    console.log(`一覧: ${join(out, "handoff.md")}`);
    console.log(`内容: ${readdirSync(out).sort().join(", ")}`);
    return worlds.every((w) => w.ok) ? 0 : 1;
  } finally {
    rmSync(temp, { recursive: true, force: true });
    bdsLock.release();
    releaseLock();
  }
}

function markdown(result: { commit: string; dirty: boolean; createdAt: string; ticks: number; worlds: WorldSummary[] }): string {
  const yes = (value: boolean | null) => value == null ? "—" : value ? "○" : "×";
  const rows = [
    "# 実クライアント確認に渡すワールド一式", "",
    `コミット \`${result.commit}\`${result.dirty ? "（未コミットの変更あり）" : ""}、作成 ${result.createdAt}。BDS の観測は load 後の ${result.ticks} tick。`, "",
    "| ワールド | 大きさ | 要対応 | 注意 | BDS 起動 | パック | load | tick | 失敗行 load / tick | コンテンツエラー | 書き直し | 判定 |",
    "| --- | ---: | ---: | ---: | --- | --- | --- | ---: | --- | ---: | --- | --- |",
  ];
  for (const w of result.worlds) {
    const b = w.bedrock;
    rows.push(`| ${w.file} | ${(w.bytes / 1024 / 1024).toFixed(1)} MB | ${w.warnings.bySeverity.action ?? 0} | ${w.warnings.bySeverity.caution ?? 0} | ${yes(b.loaded)} | ${yes(b.packStarted)} | ${yes(b.loadCompleted)} | ${b.ticks ?? "—"} | ${b.failedLineCount.load} / ${b.failedLineCount.tick} | ${b.contentErrors} | ${w.rewrites.map((r) => `${r.id} ${r.status}`).join("、") || "—"} | ${w.ok ? "通過" : "要確認"} |`);
  }
  rows.push("", "SHA-256 は `SHA256SUMS`、警告コード別の件数と観測の詳細は `handoff.json`、変換の詳細は各 `<ワールド>.mcworld.report.md`。", "");
  return rows.join("\n");
}

main().then((code) => { process.exitCode = code; }, (error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
