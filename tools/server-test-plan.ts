// PR の変更とテスト一覧から、実機テストの CI matrix を作る。
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { loadPlaytestScenarios, loadScenarios, readGolden } from "../packages/bridge/src/scenario/load.ts";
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
  /** シナリオ 1 件のうち Java の照合の平均秒数。省いたシナリオの見積もりから引く（#1331） */
  scenarioJavaSeconds: number;
  files: Record<string, { seconds: number; solo?: boolean }>;
};
const durations = JSON.parse(readFileSync(new URL("./server-test-durations.json", import.meta.url), "utf8")) as DurationTable;

/** ジョブへ割り当てる単位。ids の 1 件か、ファイル 1 本。skipJava はシナリオの Java の照合を省く */
type Item = { group: string; path: string; id?: string; skipJava?: boolean };

const itemSeconds = ({ group, path, skipJava }: Item, table: DurationTable) => {
  const suite = idGroups.find((id) => id === group);
  if (!suite) return table.files[path]?.seconds ?? table.defaultSeconds;
  return table.idSeconds[suite] - (skipJava ? table.scenarioJavaSeconds : 0);
};

// 長い順に、合計見積もりが最小のジョブに入れる。長大なファイルは独立させる。
// 同じ見積もりの ID は順に 1 件ずつ配られるので、隣り合う遅いシナリオも分かれる。
export function balance(items: Item[], table: DurationTable): Item[][] {
  const positive = (n: number) => Number.isFinite(n) && n > 0;
  if (!positive(table.defaultSeconds) || !positive(table.targetSeconds)
    || idGroups.some((group) => !positive(table.idSeconds[group]))
    || !positive(table.scenarioJavaSeconds) || table.scenarioJavaSeconds >= table.idSeconds.scenarios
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
/** skipJava は scenarios のうち Java の照合を省く ID（JE2BE_SCENARIO_SKIP_JAVA）。BE の照合は scenarios の全件 */
export type ServerJob = { name: string; group: string; files: string[]; scenarios: string[]; skipJava: string[]; playtests: string[]; quarantine: boolean };

const scenarioId = (path: string) => /^scenarios\/(.+?)(?:\.java(?:\.\d+\.\d+(?:\.\d+)?)?)?\.json$/.exec(path)?.[1];
const pocFamily = (path: string) => /^poc\/([^/]+)\//.exec(path)?.[1];

/**
 * 計測専用の PoC の前提（サーバーの版と検証基盤）。変わったら、過去の計測が今も成り立つかを確かめる（#1215）。
 * bedrock-target.ts は出力先 BE の固定版（SCRIPT_API_VERSION など）で、計測が読んでよい唯一の製品の定数（#1278）
 */
const measurementBasis = (path: string) => path === "tools/servers.json" || path === ".github/workflows/ci.yml"
  || path === "packages/converter/src/bedrock-target.ts"
  || ["packages/bridge/", "packages/bridge-pack/", "tools/server-test-"].some((prefix) => path.startsWith(prefix));

/**
 * シナリオの Java の照合が実行に使う製品のコード（#1331）。検証基盤（measurementBasis）のほかに、これが変わったら Java の照合を流す。
 * packages/bridge/src/scenario/java-golden.ts と tools/setup-servers.ts から import をたどった範囲で、
 * tools/server-test-plan.test.ts が tools/import-trace.ts の結果と一致することを確かめる。
 */
export const JAVA_SCENARIO_SOURCES = [
  "packages/converter/src/block-defaults.ts",
  "packages/converter/src/item-restore.ts",
  "packages/converter/src/java-runtime.ts",
  "packages/converter/src/java-world.ts",
  "packages/core/src/command/arguments.ts",
  "packages/core/src/command/bedrock-command-ids.ts",
  "packages/core/src/command/ir-codec.ts",
  "packages/core/src/command/item-predicate-macro.ts",
  "packages/core/src/command/java-release.ts",
  "packages/core/src/command/legacy-item-keys.ts",
  "packages/core/src/command/macro-arguments.ts",
  "packages/core/src/command/normalize-1-20-5.ts",
  "packages/core/src/command/normalize-1-21-11.ts",
  "packages/core/src/command/normalize-1-21-2.ts",
  "packages/core/src/command/normalize-1-21-4.ts",
  "packages/core/src/command/normalize-1-21-5-equipment.ts",
  "packages/core/src/command/normalize-1-21-9.ts",
  "packages/core/src/command/normalize-1-21.ts",
  "packages/core/src/command/normalize-26-1.ts",
  "packages/core/src/command/normalize-26-2.ts",
  "packages/core/src/command/normalize-26-3-display.ts",
  "packages/core/src/command/normalize-26-3.ts",
  "packages/core/src/command/normalize-arguments.ts",
  "packages/core/src/command/normalize-command.ts",
  "packages/core/src/command/normalize-schedule-26-3.ts",
  "packages/core/src/command/reader.ts",
  "packages/core/src/command/snbt.ts",
  "packages/core/src/command/version.ts",
  "packages/core/src/features/effect/ids.ts",
  "packages/core/src/features/entity/display-schema.ts",
  "packages/core/src/features/entity/initial-equipment.ts",
  "packages/core/src/features/entity/mannequin.ts",
  "packages/core/src/features/entity_nbt/equipment.ts",
  "packages/core/src/features/entity_nbt/source-stacks.ts",
  "packages/core/src/features/item/book.ts",
  "packages/core/src/features/item/components.ts",
  "packages/core/src/features/item/enchantments.ts",
  "packages/core/src/features/item/lore-data.ts",
  "packages/core/src/features/item/name.ts",
  "packages/core/src/features/score/display.ts",
  "packages/core/src/features/text/click.ts",
  "packages/core/src/features/text/components.ts",
  "packages/core/src/features/text/rawtext.ts",
  "packages/core/src/java/world.ts",
  "packages/core/src/nbt/nbt.ts",
  "packages/core/src/runtime/item-predicate.ts",
  "packages/core/src/runtime/nbt-mutation.ts",
  "packages/core/src/runtime/nbt-path.ts",
  "packages/core/src/runtime/predicate-json.ts",
  "tools/setup-assets.ts",
  "tools/setup-servers.ts",
];

/** Java の照合を動かす設定（依存の版、テストの実行設定）。import をたどっても見つからないもの */
const javaScenarioConfig = ["package.json", "package-lock.json", "packages/core/package.json", "packages/converter/package.json",
  "vitest.servers.config.ts", "tools/run-server-test-job.ts"];

/** Java の照合の結果を変え得る変更か（#1331） */
export const javaScenarioBasis = (path: string) => measurementBasis(path) || javaScenarioConfig.includes(path) || JAVA_SCENARIO_SOURCES.includes(path);

/**
 * Java の照合を流すシナリオ ID。undefined は全件。
 * changes が undefined（差分を取得できない、PR 以外）か、Java の前提（javaScenarioBasis）が変わったら全件。
 * それ以外は、定義か正解 JSON が変わったシナリオと、固定版の正解データがないシナリオ（CI で失敗させる）だけ。
 */
export function javaScenarioRuns(ids: string[], changes: string[] | undefined, goldens: ReadonlySet<string>): Set<string> | undefined {
  if (changes === undefined || changes.some(javaScenarioBasis)) return undefined;
  return new Set(ids.filter((id) => !goldens.has(id) || changes.some((path) => scenarioId(path) === id)));
}

/** Java の照合の選択に使う変更。差分で省くのは PR だけで、main への push・夜間・手動実行は全件流す（#1331） */
export const javaScenarioChanges = (event: string | undefined, diff: string[] | undefined) => event === "pull_request" ? diff : undefined;

/** ジョブのテスト部分の見積もり秒数（準備は含まない） */
export function estimateSeconds(job: ServerJob, table: DurationTable = durations): number {
  const suites = idGroups.flatMap((group) => GROUPS[group]!);
  return job.scenarios.length * table.idSeconds.scenarios - job.skipJava.length * table.scenarioJavaSeconds
    + job.playtests.length * table.idSeconds.playtest
    + job.files.filter((path) => !suites.includes(path)).reduce((sum, path) => sum + (table.files[path]?.seconds ?? table.defaultSeconds), 0);
}

/**
 * changed は通常の実機テストの選択に使う変更、measurementChanges は計測専用の PoC（measurement グループ）の選択に使う変更。
 * どちらも undefined は全件。push は通常のテストを全件にしても、計測は差分で選ぶため分けて渡す。
 * javaRuns はシナリオの Java の照合を流す ID（javaScenarioRuns）。undefined は全件で、BE の照合はこれによらず流す。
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
  javaRuns: ReadonlySet<string> | undefined = undefined,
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
      .map((id) => ({ group: "scenarios", path: scenarioFiles[0]!, id, skipJava: javaRuns !== undefined && !javaRuns.has(id) })));
    // 版別文法は専用のキャッシュを使うため分ける。複数のジョブに散らすと、一部の版だけのキャッシュが保存される。
    return ["mixed", "grammar"].flatMap((group) =>
      balance(items.filter((item) => (item.group === "grammar") === (group === "grammar")), table).map((shard, index) => {
        const idsOf = (suite: IdGroup, skipJava = false) => shard.flatMap((item) => item.group === suite && (!skipJava || item.skipJava) ? item.id! : []).sort();
        return {
          name: `${isolated ? "quarantine-" : ""}${group}-${index + 1}`, group, files: [...new Set(shard.map(({ path }) => path))].sort(),
          scenarios: idsOf("scenarios"), skipJava: idsOf("scenarios", true), playtests: idsOf("playtest"), quarantine: isolated,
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
  const scenarios = loadScenarios();
  const javaRuns = javaScenarioRuns(scenarios.map(({ id }) => id), javaScenarioChanges(event, diff),
    new Set(scenarios.filter((s) => readGolden(s)).map(({ id }) => id)));
  const jobs = planServerTests(groups, scenarios.map(({ id }) => id), changed, includeQuarantine, quarantine,
    loadPlaytestScenarios().map(({ id }) => id), durations, diff, javaRuns);
  const matrix = JSON.stringify({ include: jobs });
  console.log(matrix);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${matrix}\nhas_jobs=${jobs.length > 0}\n`);
}
