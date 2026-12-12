// 成功した全件 CI のログから、tools/server-test-durations.json のファイル別秒数を更新する。
// 使い方: node tools/update-server-test-durations.ts <run ID> [<run ID>...]
// 複数の run を渡すと中央値を使う（ランナーごとの揺れをならす）。GitHub の取得には gh を使う。
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { assign } from "./server-test-groups.ts";
import { balancedGroups, type DurationTable } from "./server-test-plan.ts";

/** Vitest のファイル別の結果行から秒数（1 以上に丸める）を読む。全件 skip のファイルは時間が出ないので 1 秒とする */
export function parseDurations(log: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of log.replace(/\x1b\[[0-9;]*m/g, "").split("\n")) {
    const match = /\s[✓❯↓]\s+(\S+\.servers\.test\.ts) \(\d+ tests?\b[^)]*\)(?:\s+(\d+)ms)?/.exec(line);
    if (match) out.set(match[1]!, Math.max(1, Math.round(Number(match[2] ?? 0) / 1000)));
  }
  return out;
}

/** 対象ファイルだけの表を作る。どの run にも実測がないファイルがあればエラーにする。solo などの指定は引き継ぐ */
export function updateTable<T extends DurationTable>(table: T, files: string[], runs: Map<string, number>[]): T {
  const missing = files.filter((path) => !runs.some((run) => run.has(path)));
  if (missing.length) throw new Error(`No measured duration: ${missing.join(", ")}`);
  const median = (path: string) => {
    const values = runs.flatMap((run) => run.get(path) ?? []).sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)]!;
  };
  return { ...table, files: Object.fromEntries([...files].sort().map((path) => [path, { ...table.files[path], seconds: median(path) }])) };
}

if (import.meta.main) {
  const ids = process.argv.slice(2);
  if (!ids.length || ids.some((id) => !/^\d+$/.test(id))) {
    console.error("usage: node tools/update-server-test-durations.ts <run ID> [<run ID>...]");
    process.exit(2);
  }
  const gh = (...args: string[]) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const runs: Map<string, number>[] = [];
  const source: string[] = [];
  for (const id of ids) {
    const run = JSON.parse(gh("run", "view", id, "--json", "url,conclusion,jobs")) as
      { url: string; conclusion: string; jobs: { name: string; databaseId: number }[] };
    if (run.conclusion !== "success") throw new Error(`Run ${id} is not successful: ${run.conclusion}`);
    const measured = new Map<string, number>();
    for (const job of run.jobs.filter(({ name }) => /^servers \/ (?!result$)/.test(name))) {
      const log = gh("api", `repos/{owner}/{repo}/actions/jobs/${job.databaseId}/logs`);
      for (const [path, seconds] of parseDurations(log)) measured.set(path, seconds);
    }
    runs.push(measured);
    source.push(run.url);
  }
  const path = new URL("./server-test-durations.json", import.meta.url);
  const groups = assign();
  const table = JSON.parse(readFileSync(path, "utf8")) as DurationTable & { source: string[] };
  const next = updateTable({ ...table, source }, balancedGroups.flatMap((group) => groups[group]!), runs);
  writeFileSync(path, JSON.stringify(next, null, 2) + "\n");
  console.log(`${Object.keys(next.files).length} files from ${ids.length} run(s)`);
}
