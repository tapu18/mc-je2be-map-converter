// PR の変更とテスト一覧から、実機テストの CI matrix を作る。
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { loadPlaytestScenarios, loadScenarios } from "../packages/bridge/src/scenario/load.ts";
import { repoRoot } from "../packages/bridge/src/paths.ts";
import { inertBaseChange } from "./agent-runner/policy.ts";
import { assign } from "./server-test-groups.ts";

/** シナリオ ID で分割するグループの 1 ジョブあたりの最大件数。準備込みで 7 分以内を目安にする（#655） */
const scenariosPerJob = 10;
const playtestsPerJob = 12;
/** 所要時間の見積もりで分割するグループ */
export const balancedGroups = ["bridge", "misc", "grammar"];
export type DurationTable = {
  defaultSeconds: number;
  targetSeconds: number;
  files: Record<string, { seconds: number; solo?: boolean }>;
};
const durations = JSON.parse(readFileSync(new URL("./server-test-durations.json", import.meta.url), "utf8")) as DurationTable;

// 長い順に、合計見積もりが最小のジョブに入れる。長大なファイルは独立させる。
export function balanceFiles(files: string[], table: DurationTable): string[][] {
  const positive = (n: number) => Number.isFinite(n) && n > 0;
  if (!positive(table.defaultSeconds) || !positive(table.targetSeconds)
    || Object.values(table.files).some(({ seconds }) => !positive(seconds))) {
    throw new Error("Invalid server test duration estimate");
  }
  const seconds = (path: string) => table.files[path]?.seconds ?? table.defaultSeconds;
  const ordered = [...files].sort((a, b) => seconds(b) - seconds(a) || a.localeCompare(b));
  const solo = ordered.filter(path => table.files[path]?.solo || seconds(path) >= table.targetSeconds);
  const shared = ordered.filter(path => !solo.includes(path));
  const count = Math.ceil(shared.reduce((sum, path) => sum + seconds(path), 0) / table.targetSeconds);
  const bins = Array.from({ length: count }, () => ({ files: [] as string[], seconds: 0 }));
  for (const path of shared) {
    const bin = bins.reduce((best, next) => next.seconds < best.seconds ? next : best);
    bin.files.push(path);
    bin.seconds += seconds(path);
  }
  return [...solo.map(path => [path]), ...bins.map(bin => bin.files.sort())];
}
type Quarantine = { files: Record<string, number>; scenarios: Record<string, number> };
type ServerJob = { name: string; group: string; files: string[]; scenarios: string[]; quarantine: boolean };

const scenarioId = (path: string) => /^scenarios\/(.+?)(?:\.java(?:\.\d+\.\d+(?:\.\d+)?)?)?\.json$/.exec(path)?.[1];
const pocFamily = (path: string) => /^poc\/([^/]+)\//.exec(path)?.[1];

// 1 ファイルのテストを、シナリオ ID の順に最大 perJob 件ずつのジョブへ分ける。
function shardIds(prefix: string, group: string, files: string[], ids: string[], perJob: number, quarantine: boolean): ServerJob[] {
  return Array.from({ length: Math.ceil(ids.length / perJob) }, (_, i) => (
    { name: `${prefix}-${i + 1}`, group, files, scenarios: ids.slice(i * perJob, (i + 1) * perJob), quarantine }));
}

export function planServerTests(
  groups: Record<string, string[]>,
  scenarios: string[],
  changed: string[] | undefined,
  nightly: boolean,
  quarantine: Quarantine,
  playtests: string[] = [],
  estimates: DurationTable = durations,
): ServerJob[] {
  const scenarioFiles = groups.scenarios;
  if (scenarioFiles?.length !== 1) throw new Error("Expected one scenario suite");
  if (groups.playtest?.length && !playtests.length) throw new Error("Expected playtest scenario IDs");
  const files = Object.entries(groups).filter(([group]) => group !== "scenarios");
  for (const [entries, known] of [
    [quarantine.files, files.flatMap(([, paths]) => paths)],
    [quarantine.scenarios, scenarios],
  ] as const) {
    for (const [id, issue] of Object.entries(entries)) {
      if (!known.includes(id) || !Number.isSafeInteger(issue) || issue < 1) {
        throw new Error(`Invalid quarantine entry: ${id} (#${issue})`);
      }
    }
  }

  // 明示的に対応づけられない変更は共有コードとして扱う。
  const families = new Set(files.flatMap(([, paths]) => paths.map(pocFamily)));
  const all = changed === undefined || changed.some((path) => {
    const family = pocFamily(path);
    // docs/ のデータ（compatibility.jsonl など）は実機テストが読むため、省くのは Markdown だけ（#822）。
    return !inertBaseChange(path) && !scenarioId(path) && !(family && families.has(family));
  });
  const jobs: ServerJob[] = [];
  for (const isolated of nightly ? [false, true] : [false]) {
    for (const [group, paths] of files) {
      const selected = paths.filter((path) => Object.hasOwn(quarantine.files, path) === isolated
        && (all || changed?.some((edit) => pocFamily(edit) !== undefined && pocFamily(edit) === pocFamily(path))));
      const prefix = isolated ? `quarantine-${group}` : group;
      if (group === "playtest") {
        if (selected.length) jobs.push(...shardIds(prefix, group, selected, playtests, playtestsPerJob, isolated));
        continue;
      }
      const balanced = balancedGroups.includes(group);
      const shards = balanced ? balanceFiles(selected, estimates) : selected.length ? [selected] : [];
      for (const [index, shard] of shards.entries()) {
        const name = balanced ? `${prefix}-${index + 1}` : prefix;
        jobs.push({ name, group, files: shard, scenarios: [], quarantine: isolated });
      }
    }
    const selected = scenarios.filter((id) => Object.hasOwn(quarantine.scenarios, id) === isolated
      && (all || changed?.some((path) => scenarioId(path) === id)));
    jobs.push(...shardIds(`${isolated ? "quarantine-" : ""}scenarios`, "scenarios", scenarioFiles, selected, scenariosPerJob, isolated));
  }
  return jobs;
}

export function changedPaths(base: string | undefined, cwd = repoRoot): string[] | undefined {
  if (!base || !/^[a-f0-9]{40}$/.test(base)) return undefined;
  try {
    // R は削除と追加に分け、移動元の影響も選択に含める。
    return execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", base, "HEAD"], { cwd, encoding: "utf8" })
      .split("\0").filter(Boolean);
  } catch {
    console.warn("PR の差分を取得できなかったため、実機テストをすべて選択します。");
    return undefined;
  }
}

export function includesQuarantine(event: string | undefined, input: string | undefined): boolean {
  return event === "schedule" || (event === "workflow_dispatch" && input === "true");
}

if (import.meta.main) {
  const event = process.env.GITHUB_EVENT_NAME;
  const changed = event === "pull_request" ? changedPaths(process.env.PR_BASE_SHA) : undefined;
  const quarantine = JSON.parse(readFileSync(new URL("./server-test-quarantine.json", import.meta.url), "utf8")) as Quarantine;
  const includeQuarantine = includesQuarantine(event, process.env.INCLUDE_QUARANTINE);
  const jobs = planServerTests(assign(), loadScenarios().map(({ id }) => id), changed, includeQuarantine, quarantine,
    loadPlaytestScenarios().map(({ id }) => id));
  const matrix = JSON.stringify({ include: jobs });
  console.log(matrix);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${matrix}\nhas_jobs=${jobs.length > 0}\n`);
}
