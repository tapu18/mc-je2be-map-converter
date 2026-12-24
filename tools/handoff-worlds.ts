// 所有者の実クライアント確認に渡すワールド一式を作り、BDS で起動を確かめる（#1277、docs/output-validation.md）。
//
//   node tools/handoff-worlds.ts --map rewind-satellite=<配布ZIP|Javaワールド> --rewrites rewind-satellite=<書き直しのディレクトリ> [--out <新しいディレクトリ>]
//
// 出力先（既定 ~/.local/share/silkport/handoff/<日付>-<コミット>/）に、代表マップ・独自クラフトの確認用ワールド・指定した配布マップの
// .mcworld と変換レポート、BDS での観測、SHA-256 を置く。配布マップの入力名は出力に書かない（仮名だけ）。
// BDS の観測は 2 回：プレイヤーなし（smoke:corpus と同じ）と、擬似プレイヤーを初期スポーンに入れた回（#1300）。
// プレイヤーありの回は、観測の後に持ち物を記録し、interaction を近い順に最大 --clicks 個右クリックする。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { paths, repoRoot } from "../packages/bridge/src/paths.ts";
import { DirLock } from "../packages/bridge/src/resources.ts";
import { acquireServerTestLock } from "../packages/bridge/src/server-test-lock.ts";
import { observe, prepareBedrockDir, UNCLASSIFIED, type Observation } from "./smoke-corpus.ts";

type Run = Observation & { failedLineCount: { load: number; tick: number } };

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
  /** Without a player, as smoke:corpus. */
  bedrock: Run;
  /** With a simulated player at the world spawn (#1300). */
  bedrockPlayer: Run;
  ok: boolean;
}

const completed = (b: Run) => b.loaded && b.packStarted && b.loadCompleted && b.observationCompleted
  && Object.values(b.errors).every((codes) => !codes.INITIALIZATION_FAILED && !codes.TICK_STOPPED);

/** 「通過」の条件。UNCLASSIFIED は変換レポートの規則の抜けで、所有者に渡す前に直す（#1301）。 */
export const passes = (w: Omit<WorldSummary, "ok">): boolean => completed(w.bedrock) && completed(w.bedrockPlayer)
  && w.bedrockPlayer.player?.spawned === true && w.rewrites.every((one) => one.status === "adopted")
  && !w.warnings.byCode[UNCLASSIFIED];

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
    out: { type: "string" }, ticks: { type: "string", default: "600" }, clicks: { type: "string", default: "10" },
  } });
  const maps = pairs(values.map, "map");
  const rewrites = pairs(values.rewrites, "rewrites");
  for (const name of rewrites.keys()) if (!maps.has(name)) throw new Error(`--rewrites ${name} に対応する --map がありません`);
  for (const name of ["representative-map", "crafting-recipes"]) if (maps.has(name)) throw new Error(`仮名 ${name} は使えません`);
  const ticks = Number(values.ticks);
  if (!/^\d+$/.test(values.ticks) || ticks < 1 || ticks > 72_000) throw new Error("--ticks は 1〜72000");
  const clicks = Number(values.clicks);
  if (!/^\d+$/.test(values.clicks) || clicks > 100) throw new Error("--clicks は 0〜100");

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
      const runs: Run[] = [];
      for (const player of [undefined, { clicks }]) {
        // observe moves the world away, so each run gets its own copy.
        const world = join(temp, name);
        execFileSync("python3", ["-I", "-c", "import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])", archive, world]);
        const observed = await observe(world, bdsDir, ticks, player);
        runs.push({ ...observed, failedLineCount: { load: lines(observed.failedLines.load), tick: lines(observed.failedLines.tick) } });
      }
      const [bedrock, bedrockPlayer] = runs as [Run, Run];
      const measured = {
        name, file, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length,
        warnings: { bySeverity: sorted(count(report.warnings.map((w) => w.severity))), byCode: sorted(count(report.warnings.map((w) => w.code))) },
        rewrites: (report.rewrites ?? []).map(({ id, status, reason }) => ({ id, status, ...(reason && { reason }) })),
        bedrock, bedrockPlayer,
      };
      const summary: WorldSummary = { ...measured, ok: passes(measured) };
      worlds.push(summary);
      for (const [label, b] of [["プレイヤーなし", bedrock], ["プレイヤーあり", bedrockPlayer]] as const) {
        console.log(`${name}（${label}）: BDS 起動 ${b.loaded}、パック ${b.packStarted}、load ${b.loadCompleted}、${b.ticks ?? "—"} tick、開始した関数 ${started(b)}、runTick 中央値 ${b.stats?.runTick.median ?? "—"} ms、失敗行 load ${b.failedLineCount.load}・tick ${b.failedLineCount.tick}`);
      }
      console.log(`${name}: 右クリック ${clickSummary(bedrockPlayer)}、書き直し ${summary.rewrites.map((r) => `${r.id}=${r.status}`).join(" ") || "なし"}`);
    }

    const result = { schemaVersion: 2, commit: head.short, dirty: head.dirty, createdAt: new Date().toISOString(), ticks, clicks, worlds };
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

const percent = (n: number, total: number) => total ? `${Math.round(n / total * 1000) / 10}%` : "—";
function started(b: Run): string {
  return b.stats ? `${b.stats.started.tick} / ${b.stats.functions}（${percent(b.stats.started.tick, b.stats.functions)}）` : "—";
}
function clickSummary(b: Run): string {
  const p = b.player;
  if (!p?.spawned) return "プレイヤーが入らなかった";
  if (p.candidates == null) return p.error ? `未完了（${p.error}）` : "未完了";
  if (!p.clicks.length) return p.candidates ? "未実行" : "interaction なし";
  const hit = p.clicks.find((c) => c.rewardsStarted.length);
  const tried = `${p.clicks.length} / ${p.candidates} 個`;
  if (hit) return `報酬の関数が開始（${hit.via === "gametest" ? "GameTest の右クリック" : "イベントの処理へ注入"}、${tried}目）`;
  const completed = p.clicks.some((c) => c.completed);
  if (!completed && p.namedCandidates === 0) return `右クリックの進捗の条件にタグが合う interaction なし、進捗の達成なし（${tried}を試行）`;
  return `${completed ? "進捗は達成したが報酬の関数は開始せず" : "進捗の達成なし"}（${tried}を試行）`;
}

export function markdown(result: { commit: string; dirty: boolean; createdAt: string; ticks: number; clicks: number; worlds: WorldSummary[] }): string {
  const yes = (value: boolean | null | undefined) => value == null ? "—" : value ? "○" : "×";
  const ms = (value: number | null | undefined) => value == null ? "—" : String(value);
  const diagnostics = (b: Run) => Object.values(b.errors).reduce((n, codes) => n + Object.values(codes).reduce((a, c) => a + c, 0), 0);
  const rows = [
    "# 実クライアント確認に渡すワールド一式", "",
    `コミット \`${result.commit}\`${result.dirty ? "（未コミットの変更あり）" : ""}、作成 ${result.createdAt}。BDS の観測は load 後の ${result.ticks} tick を 2 回：プレイヤーなしと、擬似プレイヤー 1 人を初期スポーンに入れた回。`, "",
    "| ワールド | 大きさ | 要対応 | 注意 | 分類できない警告 | 書き直し | 判定 |",
    "| --- | ---: | ---: | ---: | ---: | --- | --- |",
  ];
  for (const w of result.worlds) {
    rows.push(`| ${w.file} | ${(w.bytes / 1024 / 1024).toFixed(1)} MB | ${w.warnings.bySeverity.action ?? 0} | ${w.warnings.bySeverity.caution ?? 0} | ${w.warnings.byCode[UNCLASSIFIED] ?? 0} | ${w.rewrites.map((r) => `${r.id} ${r.status}`).join("、") || "—"} | ${w.ok ? "通過" : "要確認"} |`);
  }
  rows.push("", "## BDS の観測", "",
    "開始した関数は、観測の終わりまでに 1 回でも実行を始めた関数の数 / 同梱した関数の数。runTick は観測した tick ごとの所要時間（ms、1 ms 単位）。分岐は 1 回の実行の最大で、tick の上限と並べる。",
    "診断は初期化の失敗・tick の停止・関数タグの欠け・チェーンの診断の件数。", "",
    "| ワールド | プレイヤー | BDS 起動 | パック | load | tick | 開始した関数 | 達成した進捗 | runTick 中央値 / 95% / 最大 | 50 ms 超の tick | 時間予算の超過 | 分岐 最大 / 上限 | 失敗行 load / tick | 診断 | コンテンツエラー |",
    "| --- | --- | --- | --- | --- | ---: | --- | ---: | --- | ---: | ---: | --- | --- | ---: | ---: |");
  for (const w of result.worlds) {
    for (const [label, b] of [["なし", w.bedrock], ["あり", w.bedrockPlayer]] as const) {
      const s = b.stats;
      rows.push(`| ${w.file} | ${label}${b.player && !b.player.spawned ? "（入れず）" : ""} | ${yes(b.loaded)} | ${yes(b.packStarted)} | ${yes(b.loadCompleted)} | ${b.ticks ?? "—"} | ${started(b)} | ${s ? `${s.advancements.completed} / ${s.advancements.defined}` : "—"} | ${s ? `${ms(s.runTick.median)} / ${ms(s.runTick.p95)} / ${ms(s.runTick.max)}` : "—"} | ${s?.runTick.over50 ?? "—"} | ${b.slowTicks ?? "—"} | ${s ? `${s.maxBranches} / ${s.branchBudget}` : "—"} | ${b.failedLineCount.load} / ${b.failedLineCount.tick} | ${diagnostics(b)} | ${b.contentErrors} |`);
    }
  }
  rows.push("", "## プレイヤーありの回", "",
    `持ち物は観測の終わり（load 後 ${result.ticks} tick）の手持ち。「壊せる」は「壊せるブロック」（can_destroy）が付いた道具の数。右クリックは interaction を（右クリックの進捗の条件にタグが合うもの → 近い順に）最大 ${result.clicks} 個、報酬の関数が始まるまで試す。「右クリック後」は最後に右クリックした直後の持ち物。`, "",
    "| ワールド | ゲームモード | 持ち物 | うち壊せる | 右クリック | 右クリック後の持ち物 / うち壊せる |", "| --- | --- | ---: | ---: | --- | --- |");
  for (const w of result.worlds) {
    const p = w.bedrockPlayer.player, items = p?.inventory?.items ?? [], after = p?.clicks.at(-1)?.inventory;
    rows.push(`| ${w.file} | ${p?.inventory?.gameMode ?? "—"} | ${p?.inventory ? items.length : "—"} | ${p?.inventory ? items.filter((i) => i.canDestroy > 0).length : "—"} | ${clickSummary(w.bedrockPlayer)} | ${after ? `${after.length} / ${after.filter((i) => i.canDestroy > 0).length}` : "—"} |`);
  }
  rows.push("", "SHA-256 は `SHA256SUMS`、警告コード別の件数、関数ごとの失敗行、持ち物の一覧、右クリックの各回は `handoff.json`、変換の詳細は各 `<ワールド>.mcworld.report.md`。", "");
  return rows.join("\n");
}

if (import.meta.main) main().then((code) => { process.exitCode = code; }, (error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
