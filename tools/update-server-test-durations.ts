// 成功した全件 CI のログから、tools/server-test-durations.json のファイル別・ID 別の秒数を更新する。
// 使い方: node tools/update-server-test-durations.ts <run ID> [<run ID>...]
// 複数の run を渡すと中央値を使う（ランナーごとの揺れをならす）。GitHub の取得には gh を使う。
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { loadPlaytestScenarios, loadScenarios } from "../packages/bridge/src/scenario/load.ts";
import { assign } from "./server-test-groups.ts";
import { idGroups, type DurationTable } from "./server-test-plan.ts";

/** Vitest のファイル別の結果行から秒数（1 以上に丸める）を読む。全件 skip のファイルは時間が出ないので 1 秒とする */
export function parseDurations(log: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of log.replace(/\x1b\[[0-9;]*m/g, "").split("\n")) {
    const match = /\s[✓❯↓]\s+(\S+\.servers\.test\.ts) \(\d+ tests?\b[^)]*\)(?:\s+(\d+)ms)?/.exec(line);
    if (match) out.set(match[1]!, Math.max(1, Math.round(Number(match[2] ?? 0) / 1000)));
  }
  return out;
}

/** 1 ジョブのログから、ID で分割したテストごとに実行した ID の件数を数える */
export function countIds(log: string): Record<typeof idGroups[number], number> {
  const ids = { scenarios: new Set<string>(), playtest: new Set<string>() };
  for (const line of log.replace(/\x1b\[[0-9;]*m/g, "").split("\n")) {
    const match = /\s[✓❯]\s+(?:scenario (\S+)|(\S+): buttons survive)\s/.exec(line);
    if (match?.[1]) ids.scenarios.add(match[1]);
    if (match?.[2]) ids.playtest.add(match[2]);
  }
  return { scenarios: ids.scenarios.size, playtest: ids.playtest.size };
}

/** シナリオの Java の照合の秒数と件数。Vitest がテストごとに出す行（300ms 以上）を読む（#1331） */
export function parseJavaScenarioSeconds(log: string): { seconds: number; count: number } {
  let seconds = 0;
  let count = 0;
  for (const line of log.replace(/\x1b\[[0-9;]*m/g, "").split("\n")) {
    const match = /\s[✓×]\s+java matches the golden data (\d+)ms\s*$/.exec(line);
    if (!match) continue;
    seconds += Number(match[1]) / 1000;
    count++;
  }
  return { seconds, count };
}

/** 1 つの run で測った ID ごとの秒数。scenarios は照合ごと */
export type IdDurations = { java: Map<string, number>; bedrock: Map<string, number>; playtest: Map<string, number> };

/** ID で分割したテストの秒数を ID ごとに読む（#1226）。再試行したケースは 2 回分の時間になるので使わない */
export function parseIdSeconds(log: string, out: IdDurations = { java: new Map(), bedrock: new Map(), playtest: new Map() }): IdDurations {
  let scenario: string | undefined;
  for (const line of log.replace(/\x1b\[[0-9;]*m/g, "").split("\n")) {
    const match = /\s[✓❯]\s+scenario (\S+)|\s✓\s+(java|bedrock) matches the golden data (\d+)ms\s*$|\s✓\s+(\S+): buttons survive\s.*\s(\d+)ms\s*$/.exec(line);
    if (match?.[1]) scenario = match[1];
    else if (match?.[2] && scenario) out[match[2] as "java" | "bedrock"].set(scenario, Number(match[3]) / 1000);
    else if (match?.[4]) out.playtest.set(match[4], Number(match[5]) / 1000);
  }
  return out;
}

/** ID ごとの秒数の表（run の中央値、1 以上の整数）を作る。実測のない ID は載せず、見積もりでは平均を使う */
export function idTable(runs: IdDurations[], scenarios: string[], playtests: string[]): DurationTable["ids"] {
  const median = (kind: keyof IdDurations, id: string) => {
    const measured = runs.flatMap((run) => run[kind].get(id) ?? []);
    return measured.length ? medianOf(measured) : undefined;
  };
  const whole = (seconds: number) => Math.max(1, Math.round(seconds));
  return {
    scenarios: Object.fromEntries([...scenarios].sort().flatMap((id) => {
      const java = median("java", id);
      return java === undefined ? [] : [[id, { seconds: whole(java + (median("bedrock", id) ?? 0)), javaSeconds: whole(java) }]];
    })),
    playtest: Object.fromEntries([...playtests].sort().flatMap((id) => {
      const seconds = median("playtest", id);
      return seconds === undefined ? [] : [[id, { seconds: whole(seconds) }]];
    })),
  };
}

const medianOf = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

/**
 * 対象ファイルだけの表を作る。どの run にも実測がないファイルがあればエラーにする。solo などの指定は引き継ぐ。
 * optional（main の push では普段動かない計測専用の PoC）は、実測がなければ今の値を残す。
 */
export function updateTable<T extends DurationTable>(table: T, files: string[], runs: Map<string, number>[], optional: string[] = []): T {
  const kept = (path: string) => optional.includes(path) && table.files[path] !== undefined;
  const missing = files.filter((path) => !kept(path) && !runs.some((run) => run.has(path)));
  if (missing.length) throw new Error(`No measured duration: ${missing.join(", ")}`);
  const median = (path: string) => {
    const measured = runs.flatMap((run) => run.get(path) ?? []);
    return measured.length ? medianOf(measured) : table.files[path]!.seconds;
  };
  return { ...table, files: Object.fromEntries([...files].sort().map((path) => [path, { ...table.files[path], seconds: median(path) }])) };
}

if (import.meta.main) {
  const ids = process.argv.slice(2);
  if (!ids.length || ids.some((id) => !/^\d+$/.test(id))) {
    console.error("usage: node tools/update-server-test-durations.ts <run ID> [<run ID>...]");
    process.exit(2);
  }
  const exec = promisify(execFile);
  // 読み取りだけなので、接続の時間切れなどは 2 回までやり直す
  const gh = async (...args: string[]): Promise<string> => {
    for (let retries = 2; ; retries--) {
      try {
        return (await exec("gh", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })).stdout;
      } catch (error) {
        if (!retries) throw error;
      }
    }
  };
  const runs: Map<string, number>[] = [];
  const source: string[] = [];
  const groups = assign();
  const perId = { scenarios: [] as number[], playtest: [] as number[] };
  const javaPerId: number[] = [];
  const idRuns: IdDurations[] = [];
  for (const id of ids) {
    const run = JSON.parse(await gh("run", "view", id, "--json", "url,conclusion,jobs")) as
      { url: string; conclusion: string; jobs: { name: string; databaseId: number }[] };
    if (run.conclusion !== "success") throw new Error(`Run ${id} is not successful: ${run.conclusion}`);
    const measured = new Map<string, number>();
    const suites = { scenarios: { seconds: 0, ids: 0 }, playtest: { seconds: 0, ids: 0 } };
    // ログの取得が所要時間のほとんどを占めるため、1 つの run のジョブは並行して取得する
    const logs = await Promise.all(run.jobs.filter(({ name }) => /^servers \/ (?!result$)/.test(name))
      .map(({ databaseId }) => gh("api", `repos/{owner}/{repo}/actions/jobs/${databaseId}/logs`)));
    const java = { seconds: 0, count: 0 };
    const idSeconds: IdDurations = { java: new Map(), bedrock: new Map(), playtest: new Map() };
    for (const log of logs) {
      parseIdSeconds(log, idSeconds);
      const { seconds, count } = parseJavaScenarioSeconds(log);
      java.seconds += seconds;
      java.count += count;
      for (const [path, seconds] of parseDurations(log)) {
        measured.set(path, seconds);
        const suite = idGroups.find((group) => groups[group]!.includes(path));
        if (suite) {
          suites[suite].seconds += seconds;
          suites[suite].ids += countIds(log)[suite];
        }
      }
    }
    for (const group of idGroups) {
      if (!suites[group].ids) throw new Error(`Run ${id} has no measured ${group} IDs`);
      perId[group].push(suites[group].seconds / suites[group].ids);
    }
    if (!java.count) throw new Error(`Run ${id} has no measured Java scenario checks`);
    javaPerId.push(java.seconds / java.count);
    runs.push(measured);
    idRuns.push(idSeconds);
    source.push(run.url);
  }
  const path = new URL("./server-test-durations.json", import.meta.url);
  const table = JSON.parse(readFileSync(path, "utf8")) as DurationTable & { source: string[] };
  const idSeconds = { scenarios: Math.ceil(medianOf(perId.scenarios)), playtest: Math.ceil(medianOf(perId.playtest)) };
  const files = Object.entries(groups).filter(([group]) => !idGroups.some((id) => id === group)).flatMap(([, paths]) => paths);
  // 省いたときの見積もりを小さく見すぎないよう、Java の照合の秒数は切り捨てる
  const scenarioJavaSeconds = Math.max(1, Math.floor(medianOf(javaPerId)));
  const perIdTable = idTable(idRuns, loadScenarios().map(({ id }) => id), loadPlaytestScenarios().map(({ id }) => id));
  const next = updateTable({ ...table, source, idSeconds, scenarioJavaSeconds, ids: perIdTable }, files, runs, groups.measurement);
  writeFileSync(path, JSON.stringify(next, null, 2) + "\n");
  console.log(`${Object.keys(next.files).length} files, ${Object.keys(next.ids.scenarios).length} scenarios, ${Object.keys(next.ids.playtest).length} playtests from ${ids.length} run(s)`);
}
