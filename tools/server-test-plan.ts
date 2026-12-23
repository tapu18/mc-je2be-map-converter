// PR の変更とテスト一覧から、実機テストの CI matrix を作る。
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { loadPlaytestScenarios, loadScenarios } from "../packages/bridge/src/scenario/load.ts";
import { repoRoot } from "../packages/bridge/src/paths.ts";
import { inertBaseChange } from "./agent-runner/policy.ts";
import { assign, GROUPS } from "./server-test-groups.ts";

/** 通常の実機ジョブの上限。GitHub Actions の同時実行枠 20 から、並行する check の 1 本を引く（#958） */
export const maxServerJobs = 19;
/** シナリオ ID で分割するグループ。ほかのグループはファイル単位で分割する */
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

/** ジョブへ割り当てる単位。ids の 1 件か、ファイル 1 本 */
type Item = { group: string; path: string; id?: string };

const itemSeconds = ({ group, path }: Item, table: DurationTable) => {
  const suite = idGroups.find((id) => id === group);
  return suite ? table.idSeconds[suite] : table.files[path]?.seconds ?? table.defaultSeconds;
};

// 長い順に、合計見積もりが最小のジョブに入れる。長大なファイルは独立させる。
// 同じ見積もりの ID は順に 1 件ずつ配られるので、隣り合う遅いシナリオも分かれる。
export function balance(items: Item[], table: DurationTable): Item[][] {
  const positive = (n: number) => Number.isFinite(n) && n > 0;
  if (!positive(table.defaultSeconds) || !positive(table.targetSeconds)
    || idGroups.some((group) => !positive(table.idSeconds[group]))
    || Object.values(table.files).some(({ seconds }) => !positive(seconds))) {
    throw new Error("Invalid server test duration estimate");
  }
  const key = ({ path, id }: Item) => `${path}\0${id ?? ""}`;
  const ordered = items.map((item) => ({ item, seconds: itemSeconds(item, table) }))
    .sort((a, b) => b.seconds - a.seconds || key(a.item).localeCompare(key(b.item)));
  const isSolo = ({ item, seconds }: typeof ordered[number]) => !item.id && (table.files[item.path]?.solo || seconds >= table.targetSeconds);
  const shared = ordered.filter((entry) => !isSolo(entry));
  const count = Math.ceil(shared.reduce((sum, { seconds }) => sum + seconds, 0) / table.targetSeconds);
  const bins = Array.from({ length: count }, () => ({ items: [] as Item[], seconds: 0 }));
  for (const { item, seconds } of shared) {
    const bin = bins.reduce((best, next) => next.seconds < best.seconds ? next : best);
    bin.items.push(item);
    bin.seconds += seconds;
  }
  return [...ordered.filter(isSolo).map(({ item }) => [item]), ...bins.map((bin) => bin.items)];
}
type Quarantine = { files: Record<string, number>; scenarios: Record<string, number> };
export type ServerJob = { name: string; group: string; files: string[]; scenarios: string[]; playtests: string[]; quarantine: boolean };

const scenarioId = (path: string) => /^scenarios\/(.+?)(?:\.java(?:\.\d+\.\d+(?:\.\d+)?)?)?\.json$/.exec(path)?.[1];
const pocFamily = (path: string) => /^poc\/([^/]+)\//.exec(path)?.[1];

/**
 * 計測専用の PoC の前提（サーバーの版と検証基盤）。変わったら、過去の計測が今も成り立つかを確かめる（#1215）。
 * bedrock-target.ts は出力先 BE の固定版（SCRIPT_API_VERSION など）で、計測が読んでよい唯一の製品の定数（#1278）
 */
const measurementBasis = (path: string) => path === "tools/servers.json" || path === ".github/workflows/ci.yml"
  || path === "packages/converter/src/bedrock-target.ts"
  || ["packages/bridge/", "packages/bridge-pack/", "tools/server-test-"].some((prefix) => path.startsWith(prefix));

/** ジョブのテスト部分の見積もり秒数（準備は含まない） */
export function estimateSeconds(job: ServerJob, table: DurationTable = durations): number {
  const suites = idGroups.flatMap((group) => GROUPS[group]!);
  return job.scenarios.length * table.idSeconds.scenarios + job.playtests.length * table.idSeconds.playtest
    + job.files.filter((path) => !suites.includes(path)).reduce((sum, path) => sum + (table.files[path]?.seconds ?? table.defaultSeconds), 0);
}

/**
 * changed は通常の実機テストの選択に使う変更、measurementChanges は計測専用の PoC（measurement グループ）の選択に使う変更。
 * どちらも undefined は全件。push は通常のテストを全件にしても、計測は差分で選ぶため分けて渡す。
 */
export function planServerTests(
  groups: Record<string, string[]>,
  scenarios: string[],
  changed: string[] | undefined,
  nightly: boolean,
  quarantine: Quarantine,
  playtests: string[] = [],
  estimates: DurationTable = durations,
  measurementChanges: string[] | undefined = changed,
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

  const families = new Set(files.flatMap(([, paths]) => paths.map(pocFamily)));
  const knownFamily = (path: string) => {
    const family = pocFamily(path);
    return family !== undefined && families.has(family);
  };
  // 明示的に対応づけられない変更は共有コードとして扱う。
  // docs/ のデータ（compatibility.jsonl など）は実機テストが読むため、省くのは Markdown だけ（#822）。
  const all = changed === undefined || changed.some((path) => !inertBaseChange(path) && !scenarioId(path) && !knownFamily(path));
  // poc/ のうち、テストのあるディレクトリに対応しないものは PoC 間の共有とみなす。
  const allMeasurements = measurementChanges === undefined
    || measurementChanges.some((path) => measurementBasis(path) || (path.startsWith("poc/") && !inertBaseChange(path) && !knownFamily(path)));
  const selected = (group: string, path: string) => {
    const [every, edits] = group === "measurement" ? [allMeasurements, measurementChanges] : [all, changed];
    const family = pocFamily(path);
    return every || (family !== undefined && edits!.some((edit) => pocFamily(edit) === family));
  };
  const build = (isolated: boolean, table: DurationTable): ServerJob[] => {
    const items: Item[] = files.flatMap(([group, paths]) => paths
      .filter((path) => Object.hasOwn(quarantine.files, path) === isolated && selected(group, path))
      .flatMap((path) => group === "playtest" ? playtests.map((id) => ({ group, path, id })) : [{ group, path }]));
    items.push(...scenarios.filter((id) => Object.hasOwn(quarantine.scenarios, id) === isolated
      && (all || changed?.some((path) => scenarioId(path) === id)))
      .map((id) => ({ group: "scenarios", path: scenarioFiles[0]!, id })));
    // 版別文法は専用のキャッシュを使うため分ける。複数のジョブに散らすと、一部の版だけのキャッシュが保存される。
    return ["mixed", "grammar"].flatMap((group) =>
      balance(items.filter((item) => (item.group === "grammar") === (group === "grammar")), table).map((shard, index) => {
        const idsOf = (suite: IdGroup) => shard.flatMap((item) => item.group === suite ? item.id! : []).sort();
        return {
          name: `${isolated ? "quarantine-" : ""}${group}-${index + 1}`, group, files: [...new Set(shard.map(({ path }) => path))].sort(),
          scenarios: idsOf("scenarios"), playtests: idsOf("playtest"), quarantine: isolated,
        };
      }));
  };
  // 上限に収まる最小の目標秒数を探す。単独のファイルだけで上限を超えるなら、そのまま実行する。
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
 * 残り得るので全件にする（push CI は実行中には取り消されないが、待機中の実行は新しい push に置き換わる。#1330）。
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

/** git を実行し、終了コードと標準出力を返す。起動できなければ status は null */
export type GitRunner = (args: string[]) => { status: number | null; stdout: string };
const runGit: GitRunner = (args) => {
  const result = spawnSync("git", args, { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return { status: result.status, stdout: result.stdout ?? "" };
};

export type MergeOnlyUpdate =
  | { skip: true; head: string; parent: string; main: string; run: string }
  | { skip: false; reason: string };

const sha = (value: string | undefined): value is string => !!value && /^[a-f0-9]{40}$/.test(value);

/**
 * PR の head が、実機テストを含む CI に成功した head へ main を取り込んだだけのマージコミットか（#1330）。
 * 次をすべて満たすときに限り skip。確かめられないときは skip しない。
 * - head が親 2 つのマージコミットで、第 2 親が main（PR の base）の履歴にある
 * - head のツリーが両親の自動マージ（git merge-tree）の結果と一致する（衝突の解消や追加の編集がない）
 * - 第 1 親を head とする pull_request の CI が成功している（verify が実行の URL を返す）
 * 取り込んだ main の変更は main の push CI が検証し、PR の変更は第 1 親の CI が検証済みなので、
 * 合成で壊れうる `check` だけを流す。実機テストでしか出ない意味的競合はマージ後の main の push CI で見つける。
 */
export async function mergeOnlyUpdate(
  head: string | undefined, base: string | undefined, baseRef: string | undefined,
  verify: (parent: string) => Promise<string | undefined>, git: GitRunner = runGit,
): Promise<MergeOnlyUpdate> {
  if (baseRef !== "main") return { skip: false, reason: `PR の base が main ではない（${baseRef ?? "不明"}）` };
  if (!sha(head) || !sha(base)) return { skip: false, reason: "head または base の SHA が不明" };
  const parents = git(["rev-list", "--parents", "-n", "1", head]);
  if (parents.status !== 0) return { skip: false, reason: `head ${head} の親を取得できない` };
  const [, parent, main, ...rest] = parents.stdout.trim().split(/\s+/);
  if (!sha(parent) || !sha(main) || rest.length) return { skip: false, reason: `head ${head} は親 2 つのマージコミットではない` };
  const ancestor = git(["merge-base", "--is-ancestor", main, base]).status;
  if (ancestor !== 0) {
    return { skip: false, reason: ancestor === 1 ? `第 2 親 ${main} が main（${base}）の履歴にない` : `第 2 親 ${main} が main の履歴にあるか確かめられない` };
  }
  const merged = git(["merge-tree", "--write-tree", parent, main]);
  const tree = git(["rev-parse", `${head}^{tree}`]);
  const mergedTree = merged.stdout.split("\n")[0]?.trim();
  if (merged.status !== 0 || tree.status !== 0 || !sha(mergedTree)) {
    return { skip: false, reason: merged.status === 1 ? "両親の自動マージが衝突する（衝突を解消したマージ）" : "両親の自動マージを確かめられない" };
  }
  if (mergedTree !== tree.stdout.trim()) return { skip: false, reason: "head のツリーが両親の自動マージの結果と違う（衝突の解消か追加の編集がある）" };
  let run: string | undefined;
  try {
    run = await verify(parent);
  } catch (error) {
    return { skip: false, reason: `第 1 親 ${parent} の pull_request の CI を確かめられない（${error}）` };
  }
  if (!run) return { skip: false, reason: `第 1 親 ${parent} の最新の pull_request の CI が成功していない` };
  return { skip: true, head, parent, main, run };
}

/**
 * sha を head とする pull_request の CI の最新の実行が成功していれば、その URL を返す。
 * 失敗・取消・未完了・実行なしは undefined。API の失敗は例外。
 * 最新だけを見るのは、成功の後に再実行が失敗・実行中なら検証済みとみなさないため。
 * 実機テストをこの規則で省いた実行の成功も認める（その実行の第 1 親が検証済みのため）。
 */
export async function pullRequestVerified(head: string, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  const url = `${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=100`;
  const response = await fetch(url, { headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json" } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { workflow_runs: runs } = await response.json() as {
    workflow_runs: { id: number; head_sha: string; event: string; status: string; conclusion: string | null; html_url: string }[];
  };
  const latest = runs.filter((run) => run.head_sha === head && run.event === "pull_request").sort((a, b) => b.id - a.id)[0];
  return latest?.status === "completed" && latest.conclusion === "success" ? latest.html_url : undefined;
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
  const merge = event === "pull_request"
    ? await mergeOnlyUpdate(process.env.HEAD_SHA, base, process.env.BASE_REF, (parent) => pullRequestVerified(parent))
    : undefined;
  const report = (text: string) => {
    console.error(text);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  };
  if (merge?.skip) {
    report(`実機テストを省きました（#1330）。head ${merge.head} は、検証済みの親 ${merge.parent}（${merge.run}）へ main の ${merge.main} を取り込んだだけのマージです。check は流します。`);
  } else if (merge) {
    report(`main を取り込んだだけの更新ではないため、通常どおり実機テストを選びます: ${merge.reason}`);
  }
  const jobs = merge?.skip ? [] : planServerTests(groups, loadScenarios().map(({ id }) => id), changed, includeQuarantine, quarantine,
    loadPlaytestScenarios().map(({ id }) => id), durations, diff);
  const matrix = JSON.stringify({ include: jobs });
  console.log(matrix);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${matrix}\nhas_jobs=${jobs.length > 0}\n`);
}
