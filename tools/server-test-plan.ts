// PR の変更とテスト一覧から、実機テストの CI matrix を作る。
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { loadPlaytestScenarios, loadScenarios } from "../packages/bridge/src/scenario/load.ts";
import { repoRoot } from "../packages/bridge/src/paths.ts";
import { inertBaseChange } from "./agent-runner/policy.ts";
import { assign } from "./server-test-groups.ts";

/** 通常の実機ジョブの上限。GitHub Actions の同時実行枠 20 から、並行する check の 1 本を引く（#958） */
export const maxServerJobs = 19;
/** シナリオ ID で分割するグループ。ほかのグループはファイルの所要時間で分割する */
export const idGroups = ["scenarios", "playtest"] as const;
type IdGroup = typeof idGroups[number];
export type DurationTable = {
  defaultSeconds: number;
  /** 1 ジョブの見積もりの目標。上限本数に収まらないときは、収まるまで引き上げる */
  targetSeconds: number;
  /** シナリオ ID 1 件あたりの平均秒数 */
  idSeconds: Record<IdGroup, number>;
  files: Record<string, { seconds: number; solo?: boolean }>;
};
const durations = JSON.parse(readFileSync(new URL("./server-test-durations.json", import.meta.url), "utf8")) as DurationTable;

// 長い順に、合計見積もりが最小のジョブに入れる。長大なファイルは独立させる。
export function balanceFiles(files: string[], table: DurationTable): string[][] {
  const positive = (n: number) => Number.isFinite(n) && n > 0;
  if (!positive(table.defaultSeconds) || !positive(table.targetSeconds)
    || idGroups.some((group) => !positive(table.idSeconds[group]))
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
export type ServerJob = { name: string; group: string; files: string[]; scenarios: string[]; quarantine: boolean };

const scenarioId = (path: string) => /^scenarios\/(.+?)(?:\.java(?:\.\d+\.\d+(?:\.\d+)?)?)?\.json$/.exec(path)?.[1];
const pocFamily = (path: string) => /^poc\/([^/]+)\//.exec(path)?.[1];

// 1 ファイルのテストを、見積もりが目標秒数に収まる数のジョブへ分ける。
// ID 順では遅いシナリオが隣り合うため、順に 1 件ずつ配って偏りを減らす。
function shardIds(prefix: string, group: IdGroup, files: string[], ids: string[], table: DurationTable, quarantine: boolean): ServerJob[] {
  const count = Math.ceil(ids.length * table.idSeconds[group] / table.targetSeconds);
  return Array.from({ length: count }, (_, i) => (
    { name: `${prefix}-${i + 1}`, group, files, scenarios: ids.filter((_, index) => index % count === i), quarantine }));
}

/** ジョブのテスト部分の見積もり秒数（準備は含まない） */
export function estimateSeconds(job: ServerJob, table: DurationTable = durations): number {
  const group = idGroups.find((id) => id === job.group);
  return group ? job.scenarios.length * table.idSeconds[group]
    : job.files.reduce((sum, path) => sum + (table.files[path]?.seconds ?? table.defaultSeconds), 0);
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
  const build = (isolated: boolean, table: DurationTable): ServerJob[] => {
    const jobs: ServerJob[] = [];
    for (const [group, paths] of files) {
      const selected = paths.filter((path) => Object.hasOwn(quarantine.files, path) === isolated
        && (all || changed?.some((edit) => pocFamily(edit) !== undefined && pocFamily(edit) === pocFamily(path))));
      const prefix = isolated ? `quarantine-${group}` : group;
      if (group === "playtest") {
        if (selected.length) jobs.push(...shardIds(prefix, group, selected, playtests, table, isolated));
        continue;
      }
      for (const [index, shard] of balanceFiles(selected, table).entries()) {
        jobs.push({ name: `${prefix}-${index + 1}`, group, files: shard, scenarios: [], quarantine: isolated });
      }
    }
    const selected = scenarios.filter((id) => Object.hasOwn(quarantine.scenarios, id) === isolated
      && (all || changed?.some((path) => scenarioId(path) === id)));
    jobs.push(...shardIds(`${isolated ? "quarantine-" : ""}scenarios`, "scenarios", scenarioFiles, selected, table, isolated));
    return jobs;
  };
  // 上限に収まる最小の目標秒数を探す。グループごとに 1 本まで減っても収まらなければ、そのまま実行する。
  let table = estimates;
  let jobs = build(false, table);
  const total = jobs.reduce((sum, job) => sum + estimateSeconds(job, estimates), 0);
  while (jobs.length > maxServerJobs && table.targetSeconds <= total) {
    table = { ...table, targetSeconds: table.targetSeconds + 5 };
    jobs = build(false, table);
  }
  return nightly ? [...jobs, ...build(true, estimates)] : jobs;
}

export function changedPaths(base: string | undefined, cwd = repoRoot): string[] | undefined {
  if (!base || !/^[a-f0-9]{40}$/.test(base)) return undefined;
  try {
    // R は削除と追加に分け、移動元の影響も選択に含める。
    return execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", base, "HEAD"], { cwd, encoding: "utf8" })
      .split("\0").filter(Boolean);
  } catch {
    console.warn("差分を取得できなかったため、実機テストをすべて選択します。");
    return undefined;
  }
}

export function includesQuarantine(event: string | undefined, input: string | undefined): boolean {
  return event === "schedule" || (event === "workflow_dispatch" && input === "true");
}

/**
 * 実機テストの選択に使う変更。undefined は全件。
 * push は文書だけのときに限り省く。直前の push の CI が成功していなければ、取り消された未検証の変更が
 * 残り得るので全件にする（新しい push は実行中の push CI を取り消す）。
 */
export function selectableChanges(event: string | undefined, diff: string[] | undefined, previousVerified: boolean): string[] | undefined {
  if (event === "pull_request") return diff;
  return event === "push" && previousVerified && diff?.every(inertBaseChange) ? diff : undefined;
}

/** base を head とする push の CI が成功しているか。確かめられなければ false */
export async function previousPushVerified(base: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  try {
    const url = `${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=${base}`;
    const response = await fetch(url, { headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { workflow_runs: runs } = await response.json() as { workflow_runs: { conclusion: string | null }[] };
    return runs.some(({ conclusion }) => conclusion === "success");
  } catch (error) {
    console.warn(`直前の push の CI を確認できなかったため、実機テストをすべて選択します。${error}`);
    return false;
  }
}

if (import.meta.main) {
  const event = process.env.GITHUB_EVENT_NAME;
  const base = process.env.BASE_SHA;
  const diff = event === "pull_request" || event === "push" ? changedPaths(base) : undefined;
  const verified = event === "push" && !!diff?.every(inertBaseChange) && await previousPushVerified(base!);
  const changed = selectableChanges(event, diff, verified);
  const quarantine = JSON.parse(readFileSync(new URL("./server-test-quarantine.json", import.meta.url), "utf8")) as Quarantine;
  const includeQuarantine = includesQuarantine(event, process.env.INCLUDE_QUARANTINE);
  const groups = assign();
  const unmeasured = Object.entries(groups).filter(([group]) => !idGroups.some((id) => id === group))
    .flatMap(([, paths]) => paths).filter((path) => !durations.files[path]);
  if (unmeasured.length) {
    // 標準出力は matrix の JSON だけにする。Actions は標準エラーの注釈も読む。
    console.error(`::notice::${unmeasured.length} server test files use the default estimate. Update with: node tools/update-server-test-durations.ts <main run ID>... (${unmeasured.join(", ")})`);
  }
  const jobs = planServerTests(groups, loadScenarios().map(({ id }) => id), changed, includeQuarantine, quarantine,
    loadPlaytestScenarios().map(({ id }) => id));
  const matrix = JSON.stringify({ include: jobs });
  console.log(matrix);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${matrix}\nhas_jobs=${jobs.length > 0}\n`);
}
