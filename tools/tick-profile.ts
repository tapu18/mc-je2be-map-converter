// 変換したワールド 1 本の tick の内訳を測る（#1443、docs/smoke-corpus.md「tick の内訳」）。
//
//   npm run profile:tick -- --input <配布ZIP> --out <新しいディレクトリ> [--runs 3] [--ticks 100] [--modes plain,lines,calls,capacity]
//   npm run profile:tick -- --converted <変換済みワールドのディレクトリ> --out …
//
// 変換は 1 回だけ行い、計測の種類ごとに BDS を起動し直す。plain と lines はプレイヤーなし・ありを交互に --runs 回ずつ、
// calls と capacity は 1 回ずつ。出力は作品の関数名を含むため、リポジトリに入れない。
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { ProfileMode, TickLines, TickProfile } from "../packages/bridge/src/probe-contract.ts";
import { paths, repoRoot } from "../packages/bridge/src/paths.ts";
import { DirLock } from "../packages/bridge/src/resources.ts";
import { acquireServerTestLock } from "../packages/bridge/src/server-test-lock.ts";
import { convert, observe, prepareBedrockDir, type Observation } from "./smoke-corpus.ts";

export interface ProfileRun { mode: ProfileMode; player: boolean; round: number; load: string; observation: Observation & { profile?: TickProfile } }
const modes: readonly ProfileMode[] = ["plain", "lines", "calls", "capacity"];

/** Sums per tick by part, and by function: the parts of every function add up to runTick. */
export function splitLines(lines: TickLines, ticks: number) {
  const parts = new Map<string, [ms: number, calls: number]>(), functions = new Map<string, { total: number; core: number }>();
  for (const [key, [ms, calls]] of Object.entries(lines)) {
    const at = key.indexOf(" "), name = key.slice(0, at), part = key.slice(at + 1);
    const sum = parts.get(part) ?? [0, 0];
    parts.set(part, [sum[0] + ms / ticks, sum[1] + calls / ticks]);
    const fn = functions.get(name) ?? { total: 0, core: 0 };
    functions.set(name, { total: fn.total + ms / ticks, core: fn.core + (part === "core" ? ms / ticks : 0) });
  }
  return { parts, functions };
}

const range = (values: number[], digits = 1) => {
  const low = Math.min(...values).toFixed(digits), high = Math.max(...values).toFixed(digits);
  return low === high ? low : `${low}〜${high}`;
};
const label = (player: boolean) => player ? "あり" : "なし";

export function markdown(runs: readonly ProfileRun[]): string {
  const out = ["# tick の内訳", "", "## 回ごとの時間", "", "| 種類 | プレイヤー | 回 | 開始時の負荷 | runTick 中央値 / 95% / 最大 | tick の間隔の平均 − 保存までの中央値（ms） | TPS | 開始した関数 |", "| --- | --- | ---: | --- | --- | ---: | ---: | --- |"];
  for (const { mode, player, round, load, observation: { stats, player: seen } } of runs) {
    const window = stats?.window, t = stats?.runTick;
    out.push(`| ${mode} | ${label(player)}${player && !seen?.spawned ? "（入れず）" : ""} | ${round} | ${load} | ${t ? `${t.median} / ${t.p95} / ${t.max}` : "—"} | ${window && stats?.withCommit?.median != null ? (window.ms / window.ticks - stats.withCommit.median).toFixed(1) : "—"} | ${window ? (window.ticks * 1000 / window.ms).toFixed(1) : "—"} | ${stats ? `${stats.started.tick} / ${stats.functions}` : "—"} |`);
  }
  for (const player of [false, true]) {
    const split = runs.filter(run => run.mode === "lines" && run.player === player && run.observation.profile?.lines && run.observation.stats)
      .map(run => splitLines(run.observation.profile!.lines!, run.observation.stats!.runTick.ticks));
    if (!split.length) continue;
    const parts = [...new Set(split.flatMap(one => [...one.parts.keys()]))].map(name => ({ name, ms: split.map(one => one.parts.get(name)?.[0] ?? 0), calls: split.map(one => one.parts.get(name)?.[1] ?? 0) }))
      .sort((a, b) => Math.max(...b.ms) - Math.max(...a.ms));
    out.push("", `## 排他時間の内訳（プレイヤー${label(player)}、1 tick の平均）`, "", "| 部分 | ms | 回 |", "| --- | ---: | ---: |",
      ...parts.filter(({ ms, calls }) => Math.max(...ms) >= 0.05 || Math.max(...calls) >= 1).map(({ name, ms, calls }) => `| ${name} | ${range(ms, 2)} | ${range(calls)} |`),
      `| 合計 | ${range(split.map(one => [...one.parts.values()].reduce((n, [ms]) => n + ms, 0)))} | |`);
    const functions = [...new Set(split.flatMap(one => [...one.functions.keys()]))].map(name => ({ name, total: split.map(one => one.functions.get(name)?.total ?? 0), core: split.map(one => one.functions.get(name)?.core ?? 0) }))
      .sort((a, b) => Math.max(...b.total) - Math.max(...a.total)).slice(0, 15);
    out.push("", "| 関数 | ms | うち core |", "| --- | ---: | ---: |", ...functions.map(({ name, total, core }) => `| ${name} | ${range(total, 2)} | ${range(core, 2)} |`));
  }
  for (const { mode, player, observation: { profile, stats } } of runs) {
    if (mode === "calls" && profile?.host && profile.api && stats) {
      const per = (n: number) => (n / stats.runTick.ticks).toFixed(2);
      out.push("", `## 呼び出しの回数（プレイヤー${label(player)}、1 tick の平均）`, "", "| ホスト操作 | 回 | ms | 同じ tick で繰り返し | ms | うち間に変更なし | ms |", "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
        ...Object.entries(profile.host).sort(([, a], [, b]) => b.ms - a.ms).map(([name, h]) => `| ${name}${h.changing ? "（変更）" : ""} | ${per(h.calls)} | ${per(h.ms)} | ${per(h.repeated)} | ${per(h.repeatedMs)} | ${per(h.unchanged)} | ${per(h.unchangedMs)} |`),
        "", "| 委譲したコマンド | 回 | ms |", "| --- | ---: | ---: |", ...Object.entries(profile.forms ?? {}).sort(([, a], [, b]) => b[0] - a[0]).map(([name, [ms, count]]) => `| ${name} | ${per(count)} | ${per(ms)} |`),
        "", `コアが実行したコマンド：1 tick あたり ${per(profile.instructions ?? 0)}`,
        "", "| \`readEntityField\` のキー | 回 | ms |", "| --- | ---: | ---: |", ...Object.entries(profile.fields ?? {}).sort(([, a], [, b]) => b[0] - a[0]).map(([name, [ms, count]]) => `| ${name} | ${per(count)} | ${per(ms)} |`),
        "", "| 操作 1 回（計測窓の後） | µs |", "| --- | ---: |", ...Object.entries(profile.singles ?? {}).map(([name, us]) => `| ${name} | ${us.toFixed(1)} |`),
        "", "| Script API | 回 | ms | 繰り返し | ms | marker | ms | ホスト操作の外 | ms |", "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        ...Object.entries(profile.api).sort(([, a], [, b]) => b.ms - a.ms).filter(([, a]) => a.calls >= stats.runTick.ticks / 10).map(([name, a]) => `| ${name} | ${per(a.calls)} | ${per(a.ms)} | ${per(a.repeated)} | ${per(a.repeatedMs)} | ${per(a.marker)} | ${per(a.markerMs)} | ${per(a.core)} | ${per(a.coreMs)} |`),
        "", `計時できなかった API：${profile.fixed?.length ? profile.fixed.join("、") : "なし"}`,
        "", "| エンティティ | 数 |", "| --- | ---: |", ...Object.entries(profile.entities ?? {}).sort(([, a], [, b]) => b - a).map(([name, count]) => `| ${name} | ${count} |`),
        "", "| 列挙の形 | 種類 | 回 / tick | ms / tick（marker あり） | ms / tick（marker なし） |", "| --- | ---: | ---: | ---: | ---: |");
      for (const kind of ["all", "tags", "type", "players"]) {
        const list = profile.enumerations?.filter(one => one.kind === kind) ?? [];
        const total = (cost: (one: typeof list[number]) => number) => per(list.reduce((n, one) => n + one.count * cost(one), 0));
        out.push(`| ${kind} | ${list.length} | ${total(() => 1)} | ${total(one => one.withMarkers)} | ${total(one => one.withoutMarkers)} |`);
      }
    }
    if (mode === "capacity" && profile?.capacity) out.push("", `## コールバックの時間と tick の間隔（プレイヤー${label(player)}）`, "", "| 使う ms | 間隔の平均 | 中央値 | 95% | TPS |", "| ---: | ---: | ---: | ---: | ---: |",
      ...profile.capacity.map(({ busy, mean, median, p95 }) => `| ${busy} | ${mean.toFixed(1)} | ${median} | ${p95} | ${(1000 / mean).toFixed(1)} |`));
  }
  return out.join("\n") + "\n";
}

async function main() {
  const { values } = parseArgs({ options: { input: { type: "string" }, converted: { type: "string" }, out: { type: "string" },
    runs: { type: "string", default: "3" }, ticks: { type: "string", default: "100" }, modes: { type: "string", default: modes.join(",") } } });
  const rounds = Number(values.runs), ticks = Number(values.ticks), chosen = values.modes.split(",") as ProfileMode[];
  if (!values.out || !values.input === !values.converted || !(rounds >= 1) || !(ticks >= 1) || chosen.some(mode => !modes.includes(mode))) {
    throw new Error("--out と、--input か --converted のどちらか一方が要ります。--modes は plain,lines,calls,capacity から選びます");
  }
  const out = resolve(values.out), temp = mkdtempSync(join(tmpdir(), "je2be-profile-"));
  let release: (() => void) | undefined, lock: DirLock | undefined;
  try {
    mkdirSync(out, { mode: 0o700 });
    let converted = values.converted && resolve(values.converted);
    // Before the lock, which other worktrees wait for.
    if (!converted) {
      const sources = join(temp, "sources");
      mkdirSync(sources);
      execFileSync("python3", ["-I", join(repoRoot, "scripts/extract_smoke_worlds.py"), resolve(values.input!), sources], { stdio: "ignore", timeout: 180_000 });
      if (readdirSync(sources).length !== 1) throw new Error("ワールドが 1 つだけの ZIP を指定してください");
      converted = join(out, "world");
      const { conversion } = convert(join(sources, readdirSync(sources)[0]!), converted);
      if (conversion !== "ok") throw new Error(`変換に失敗しました：${conversion}${conversion === "missing_grammar" ? "（npm run setup:grammars で導入する）" : ""}`);
    }
    release = await acquireServerTestLock();
    const servers = new DirLock(paths.bedrockServer);
    servers.acquire();
    lock = servers;
    const bds = join(temp, "bds"), runs: ProfileRun[] = [];
    prepareBedrockDir(bds);
    const plan = [...Array(rounds).keys()].flatMap(i => chosen.filter(mode => i === 0 || mode === "plain" || mode === "lines").map(mode => ({ mode, round: i + 1 })));
    for (const { mode, round } of plan) for (const player of [false, true]) {
      const world = join(temp, "world");
      cpSync(converted, world, { recursive: true });
      const load = loadavg()[0]!.toFixed(1);
      const observation = await observe(world, bds, ticks, player ? { clicks: 0 } : undefined, mode);
      runs.push({ mode, player, round, load, observation });
      writeFileSync(join(out, "report.json"), JSON.stringify(runs, null, 1), { mode: 0o600 });
      writeFileSync(join(out, "report.md"), markdown(runs), { mode: 0o600 });
      console.log(`${mode} ${label(player)} ${round}: runTick 中央値 ${observation.stats?.runTick.median ?? "—"} ms${mode !== "plain" && !observation.profile ? "（内訳を受け取れず）" : ""}`);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
    lock?.release();
    release?.();
  }
}

if (import.meta.main) await main();
