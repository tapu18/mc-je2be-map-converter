// トリガーと PR の変更から、実機テストの CI matrix を作る。PR は変更したテストとスモーク、全件は main の定期実行（#1343）。
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { loadPlaytestScenarios, loadScenarios, readGolden } from "../packages/bridge/src/scenario/load.ts";
import { repoRoot } from "../packages/bridge/src/paths.ts";
import { inertBaseChange } from "./agent-runner/policy.ts";
import { assign, GROUPS } from "./server-test-groups.ts";

/** 通常の実機ジョブの上限。GitHub Actions の同時実行枠 20 から、並行する check の 1 本を引く（#958） */
export const maxServerJobs = 19;
/**
 * maxServerJobs に収めるために 1 ジョブの目標秒数を引き上げる上限（#1343）。これを超える量はジョブの本数を増やして流す。
 * 準備 60 秒と、見積もりからのずれの実測の最大 1.21 倍（#1226）を見込んでも、ジョブの打ち切り 20 分に収まる値
 */
export const maxTargetSeconds = 780;
/** 定期の全件で同時に動かす実機ジョブ。枠 20 の残りを PR の check に空ける。ci.yml の max-parallel と同じ値 */
export const scheduledParallel = 12;
/** 夜間（計測専用の PoC と隔離中も流す）の cron。ci.yml の schedule のうち、これ以外は 3 時間ごとの定期の全件 */
export const nightlyCron = "23 18 * * *";
/** PR でも全件を流すラベル */
export const fullLabel = "ci:full";
/** ci:full の PR で全件に成功した印。ci.yml の「servers / result」ジョブの step 名と同じ値にする（#1688） */
export const fullVerifiedStep = "全件に成功した印";

/**
 * 製品と共有のコードを変えた PR で流す、代表的な経路の小さなスモーク（#1343）。1 ジョブで、準備を含めて 5 分以内にする。
 * 変換（CLI・代表マップ・データパック・チェーン）、BDS でのランタイムの起動・保存と再起動、ボタン操作を通す。
 */
export const SMOKE = {
  files: [
    "packages/bridge/src/convert-cli.servers.test.ts",
    "packages/bridge/src/representative-map/smoke.servers.test.ts",
    "packages/runtime-host/src/bundle.servers.test.ts",
    "packages/runtime-host/src/host.servers.test.ts",
    "packages/runtime-host/src/persistence.servers.test.ts",
  ],
  scenarios: ["convert/scores-chain", "datapack/entity-nbt-write", "datapack/execute-context"],
  playtests: ["convert/gimmick-vault"],
};
/** シナリオ ID で分割するグループ。ほかのグループはファイル単位で分割する */
export const idGroups = ["scenarios", "playtest"] as const;
type IdGroup = typeof idGroups[number];
export type DurationTable = {
  defaultSeconds: number;
  /** 1 ジョブの見積もりの目標。上限本数に収まらないときは、収まるまで引き上げる */
  targetSeconds: number;
  /** シナリオ ID 1 件あたりの平均秒数。ids にない ID に使う */
  idSeconds: Record<IdGroup, number>;
  /** シナリオ 1 件のうち Java の照合の平均秒数。省いたシナリオの見積もりから引く（#1331）。ids にない ID に使う */
  scenarioJavaSeconds: number;
  /** ID ごとの秒数（#1226）。javaSeconds は seconds のうち Java の照合の分 */
  ids: { scenarios: Record<string, { seconds: number; javaSeconds: number }>; playtest: Record<string, { seconds: number }> };
  files: Record<string, { seconds: number; solo?: boolean }>;
};
const durations = JSON.parse(readFileSync(new URL("./server-test-durations.json", import.meta.url), "utf8")) as DurationTable;

/** 変わったら全件を流すパスか。poc/ のうち、テストのあるディレクトリに対応しないものは PoC 間の共有とみなす */
function fullBasis(groups: Record<string, string[]>): (path: string) => boolean {
  const families = new Set(Object.entries(groups).flatMap(([group, paths]) => group === "scenarios" ? [] : paths.map(pocFamily)));
  const known = (family: string | undefined) => family !== undefined && families.has(family);
  return (path) => measurementBasis(path) || (path.startsWith("poc/") && !inertBaseChange(path) && !known(pocFamily(path)));
}

/** ジョブへ割り当てる単位。ids の 1 件か、ファイル 1 本。skipJava はシナリオの Java の照合を省く */
type Item = { group: string; path: string; id?: string; skipJava?: boolean };

const scenarioSeconds = (id: string, skipJava: boolean, table: DurationTable) => {
  const { seconds, javaSeconds } = table.ids.scenarios[id] ?? { seconds: table.idSeconds.scenarios, javaSeconds: table.scenarioJavaSeconds };
  // BE の照合がないシナリオは、Java の照合を省くとほぼ 0 秒になる
  return skipJava ? Math.max(1, seconds - javaSeconds) : seconds;
};
const playtestSeconds = (id: string, table: DurationTable) => table.ids.playtest[id]?.seconds ?? table.idSeconds.playtest;
const fileSeconds = (path: string, table: DurationTable) => table.files[path]?.seconds ?? table.defaultSeconds;

const itemSeconds = ({ group, path, id, skipJava }: Item, table: DurationTable) => {
  if (group === "scenarios") return scenarioSeconds(id!, !!skipJava, table);
  return group === "playtest" ? playtestSeconds(id!, table) : fileSeconds(path, table);
};

// 長い順に、合計見積もりが最小のジョブに入れる。長大なファイルは独立させる。
// 実測のない ID は同じ見積もりになり、順に 1 件ずつ配られる。
export function balance(items: Item[], table: DurationTable): Item[][] {
  const positive = (n: number) => Number.isFinite(n) && n > 0;
  if (!positive(table.defaultSeconds) || !positive(table.targetSeconds)
    || idGroups.some((group) => !positive(table.idSeconds[group]))
    || !positive(table.scenarioJavaSeconds) || table.scenarioJavaSeconds >= table.idSeconds.scenarios
    || Object.values(table.ids.scenarios).some(({ javaSeconds }) => !positive(javaSeconds))
    || [table.files, table.ids.scenarios, table.ids.playtest].some((entries) => Object.values(entries).some(({ seconds }) => !positive(seconds)))) {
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
/** scenarios と playtests は同じ ID でも別々に隔離する（#1441） */
type Quarantine = { files: Record<string, number>; scenarios: Record<string, number>; playtests?: Record<string, number> };
/** skipJava は scenarios のうち Java の照合を省く ID（JE2BE_SCENARIO_SKIP_JAVA）。BE の照合は scenarios の全件 */
export type ServerJob = { name: string; group: string; files: string[]; scenarios: string[]; skipJava: string[]; playtests: string[]; quarantine: boolean };

const scenarioId = (path: string) => /^scenarios\/(.+?)(?:\.java(?:\.\d+\.\d+(?:\.\d+)?)?)?\.json$/.exec(path)?.[1];
const pocFamily = (path: string) => /^poc\/([^/]+)\//.exec(path)?.[1];

/**
 * 計測専用の PoC の前提（サーバーの版と検証基盤）。変わったら、過去の計測が今も成り立つかを確かめる（#1215）。
 * PR ではこれが変わったときも全件を流す（#1343）。テストのファイル自身は前提ではなく、変わったテストだけを流す。
 * bedrock-target.ts は出力先 BE の固定版（SCRIPT_API_VERSION など）で、計測が読んでよい唯一の製品の定数（#1278）
 */
const measurementBasis = (path: string) => !path.endsWith(".test.ts") && (path === "tools/servers.json" || path === ".github/workflows/ci.yml"
  || path === "packages/converter/src/bedrock-target.ts"
  || ["packages/bridge/", "packages/bridge-pack/", "tools/server-test-"].some((prefix) => path.startsWith(prefix)));

/**
 * シナリオの Java の照合が実行に使う製品のコード（#1331）。検証基盤（measurementBasis）のほかに、これが変わったら Java の照合を流す。
 * packages/bridge/src/scenario/java-golden.ts と tools/setup-servers.ts から import をたどった範囲で、
 * tools/server-test-plan.test.ts が tools/import-trace.ts の結果と一致することを確かめる。
 */
export const JAVA_SCENARIO_SOURCES = [
  "packages/converter/src/block-defaults.ts",
  "packages/converter/src/item-restore.ts",
  "packages/converter/src/java-grammars.ts",
  "packages/converter/src/java-runtime.ts",
  "packages/converter/src/java-world.ts",
  "packages/core/src/command/arguments.ts",
  "packages/core/src/command/bedrock-command-ids.ts",
  "packages/core/src/command/command-tree.ts",
  "packages/core/src/command/ir-codec.ts",
  "packages/core/src/command/item-predicate-macro.ts",
  "packages/core/src/command/java-release.ts",
  "packages/core/src/command/legacy-item-keys.ts",
  "packages/core/src/command/lenient-text.ts",
  "packages/core/src/command/macro-arguments.ts",
  "packages/core/src/command/normalize-1-20-2.ts",
  "packages/core/src/command/normalize-1-20-3.ts",
  "packages/core/src/command/normalize-1-20-5.ts",
  "packages/core/src/command/normalize-1-21-11.ts",
  "packages/core/src/command/normalize-1-21-2.ts",
  "packages/core/src/command/normalize-1-21-4.ts",
  "packages/core/src/command/normalize-1-21-5-banner.ts",
  "packages/core/src/command/normalize-1-21-5-equipment.ts",
  "packages/core/src/command/normalize-1-21-9.ts",
  "packages/core/src/command/normalize-1-21.ts",
  "packages/core/src/command/normalize-26-1.ts",
  "packages/core/src/command/normalize-26-2.ts",
  "packages/core/src/command/normalize-26-3-display.ts",
  "packages/core/src/command/normalize-26-3.ts",
  "packages/core/src/command/normalize-arguments.ts",
  "packages/core/src/command/normalize-command.ts",
  "packages/core/src/command/normalize-loose-lists.ts",
  "packages/core/src/command/normalize-schedule-26-3.ts",
  "packages/core/src/command/reader.ts",
  "packages/core/src/command/renamed-ids.ts",
  "packages/core/src/command/snbt.ts",
  "packages/core/src/command/text-nbt-paths.ts",
  "packages/core/src/command/version.ts",
  "packages/core/src/features/effect/ids.ts",
  "packages/core/src/features/entity/display-schema.ts",
  "packages/core/src/features/entity/frame.ts",
  "packages/core/src/features/entity/initial-equipment.ts",
  "packages/core/src/features/entity/mannequin.ts",
  "packages/core/src/features/entity_nbt/equipment.ts",
  "packages/core/src/features/entity_nbt/source-stacks.ts",
  "packages/core/src/features/item/banner.ts",
  "packages/core/src/features/item/book.ts",
  "packages/core/src/features/item/components.ts",
  "packages/core/src/features/item/enchantments.ts",
  "packages/core/src/features/item/legacy-count.ts",
  "packages/core/src/features/item/lore-data.ts",
  "packages/core/src/features/item/name.ts",
  "packages/core/src/features/score/display.ts",
  "packages/core/src/features/text/click.ts",
  "packages/core/src/features/text/component.ts",
  "packages/core/src/features/text/components.ts",
  "packages/core/src/features/text/nbt-format.ts",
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
const javaScenarioConfig = [...GROUPS.scenarios!, "package.json", "package-lock.json", "packages/core/package.json", "packages/converter/package.json",
  "vitest.servers.config.ts", "tools/run-server-test-job.ts",
  // 作品の版のシナリオ（java）が使うサーバーの配布元（#1448）
  "tools/java-grammars.json"];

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

/** Java の照合の選択に使う変更。差分で省くのは PR だけで、定期・夜間・手動実行と ci:full の PR は全件流す（#1331） */
export const javaScenarioChanges = (event: string | undefined, diff: string[] | undefined, full = false) =>
  event === "pull_request" && !full ? diff : undefined;

/**
 * PR の「全件の順番待ち」ジョブ（ci.yml の queue）に渡す値（#1689）。
 * wait は全件を流すので順番を待つ。verified は ci:full の PR で、検証済みの head へ main を取り込んだだけなので待たない。
 * 空ならジョブを流さない。ci:full の PR のマージには、このジョブの成功が要る（tools/agent-runner/policy.ts の canMerge）。
 */
export function fullQueue(groups: Record<string, string[]>, changed: string[] | undefined, full: boolean, mergeOnly: boolean): "wait" | "verified" | "" {
  if (mergeOnly) return full ? "verified" : "";
  return changed === undefined || changed.some(fullBasis(groups)) ? "wait" : "";
}

/** ジョブのテスト部分の見積もり秒数（準備は含まない） */
export function estimateSeconds(job: ServerJob, table: DurationTable = durations): number {
  const suites = idGroups.flatMap((group) => GROUPS[group]!);
  return [
    ...job.scenarios.map((id) => scenarioSeconds(id, job.skipJava.includes(id), table)),
    ...job.playtests.map((id) => playtestSeconds(id, table)),
    ...job.files.filter((path) => !suites.includes(path)).map((path) => fileSeconds(path, table)),
  ].reduce((sum, seconds) => sum + seconds, 0);
}

/** 見積もりのうち、ジョブの準備（チェックアウト、依存、サーバーの取得）。CI の実測は 22〜46 秒 */
export const setupSeconds = 60;

/** 実行全体の見積もり秒数。parallel 本の枠へ、空いた順にジョブを入れたときの最後の完了まで */
export function estimateRunSeconds(jobs: ServerJob[], parallel: number, table: DurationTable = durations): number {
  const slots = Array.from({ length: parallel }, () => 0);
  for (const job of jobs) slots[slots.indexOf(Math.min(...slots))]! += setupSeconds + estimateSeconds(job, table);
  return Math.max(...slots);
}

/**
 * changed は通常の実機テストの選択に使う変更、measurementChanges は計測専用の PoC（measurement グループ）の選択に使う変更。
 * どちらも undefined は全件、空は何も選ばない。定期の全件と ci:full は通常のテストだけを全件にするため分けて渡す（selectChanges）。
 * 差分で選ぶときは、変わったシナリオ・PoC・実機テストのファイル自身と、対応づけられない変更（製品や共有のコード）があればスモーク。
 * サーバーの版と検証基盤（measurementBasis）と、PoC 間の共有の変更は全件。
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
  const isolatedPlaytests = quarantine.playtests ?? {};
  for (const [entries, known] of [
    [quarantine.files, files.flatMap(([, paths]) => paths)],
    [quarantine.scenarios, scenarios],
    [isolatedPlaytests, playtests],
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
  const knownTest = (path: string) => Object.values(groups).some((paths) => paths.includes(path));
  const all = changed === undefined || changed.some(fullBasis(groups));
  const allMeasurements = measurementChanges === undefined || measurementChanges.some(fullBasis(groups));
  // 明示的に対応づけられない変更は共有コードとして扱い、スモークを流す。
  // docs/ のデータ（compatibility.jsonl など）は実機テストが読むため、省くのは Markdown だけ（#822）。
  const smoke = !all && changed.some((path) => !inertBaseChange(path) && !scenarioId(path) && !knownFamily(path) && !knownTest(path));
  const smokeItem = ({ path, id }: Item) => smoke && (path === scenarioFiles[0] ? SMOKE.scenarios.includes(id!)
    : id !== undefined ? SMOKE.playtests.includes(id) : SMOKE.files.includes(path));
  const selected = (group: string, path: string) => {
    const [every, edits] = group === "measurement" ? [allMeasurements, measurementChanges] : [all, changed];
    const family = pocFamily(path);
    return every || edits!.includes(path) || (family !== undefined && edits!.some((edit) => pocFamily(edit) === family));
  };
  const jobOf = (name: string, group: string, shard: Item[], isolated: boolean): ServerJob => {
    const idsOf = (suite: IdGroup, skipJava = false) => shard.flatMap((item) => item.group === suite && (!skipJava || item.skipJava) ? item.id! : []).sort();
    return {
      name, group, files: [...new Set(shard.map(({ path }) => path))].sort(),
      scenarios: idsOf("scenarios"), skipJava: idsOf("scenarios", true), playtests: idsOf("playtest"), quarantine: isolated,
    };
  };
  const build = (isolated: boolean, table: DurationTable): ServerJob[] => {
    const candidates: Item[] = files.flatMap(([group, paths]) => paths
      .flatMap((path): Item[] => group === "playtest" ? playtests.map((id) => ({ group, path, id })) : [{ group, path }]))
      .filter(({ path, id }) => (Object.hasOwn(quarantine.files, path) || (id !== undefined && Object.hasOwn(isolatedPlaytests, id))) === isolated);
    candidates.push(...scenarios.filter((id) => Object.hasOwn(quarantine.scenarios, id) === isolated)
      .map((id) => ({ group: "scenarios", path: scenarioFiles[0]!, id, skipJava: javaRuns !== undefined && !javaRuns.has(id) })));
    const smokeItems = isolated ? [] : candidates.filter(smokeItem);
    const items = candidates.filter((item) => !smokeItems.includes(item)
      && (selected(item.group, item.path) || (item.group === "scenarios" && changed?.some((path) => scenarioId(path) === item.id))));
    // 版別文法は専用のキャッシュを使うため分ける。複数のジョブに散らすと、一部の版だけのキャッシュが保存される。
    return [...(smokeItems.length ? [jobOf("smoke", "smoke", smokeItems, false)] : []), ...["mixed", "grammar"].flatMap((group) =>
      balance(items.filter((item) => (item.group === "grammar") === (group === "grammar")), table)
        .map((shard, index) => jobOf(`${isolated ? "quarantine-" : ""}${group}-${index + 1}`, group, shard, isolated)))];
  };
  // 上限に収まる最小の目標秒数を探す。maxTargetSeconds でも収まらない量は、上限を超える本数のまま順に流す。
  let table = estimates;
  let jobs = build(false, table);
  while (jobs.length > maxServerJobs && table.targetSeconds < maxTargetSeconds) {
    table = { ...table, targetSeconds: Math.min(table.targetSeconds + 5, maxTargetSeconds) };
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

/** 隔離中のテストを流すのは、夜間の実行と、明示した手動実行だけ */
export function includesQuarantine(event: string | undefined, input: string | undefined, cron: string | undefined): boolean {
  return (event === "schedule" && cron === nightlyCron) || (event === "workflow_dispatch" && input === "true");
}

export type Trigger = {
  event: string | undefined;
  /** schedule のときの cron（github.event.schedule） */
  cron?: string | undefined;
  /** workflow_dispatch の入力 periodic。cron の遅れを補う管理プログラムの起動（#1445） */
  periodic?: string | undefined;
  /** PR の差分。取得できなければ undefined */
  diff?: string[] | undefined;
  /** PR に ci:full ラベルがある */
  full?: boolean;
  /** 前回成功した全件（lastFullRunHead）からの変更。成功した全件がないか、確かめられなければ undefined */
  sinceFull?: string[] | undefined;
};

/** 3 時間ごとの定期の全件か。cron の実行と、管理プログラムが同じ範囲で起動した実行（#1445） */
export const isPeriodic = ({ event, cron, periodic }: Pick<Trigger, "event" | "cron" | "periodic">): boolean =>
  (event === "schedule" && cron !== nightlyCron) || (event === "workflow_dispatch" && periodic === "true");

/** トリガーごとの選択（#1343）。planServerTests の changed と measurementChanges に渡す。undefined は全件、空は何も選ばない */
export function selectChanges({ event, cron, periodic, diff, full = false, sinceFull }: Trigger): { changed: string[] | undefined; measurementChanges: string[] | undefined } {
  const none: string[] = [];
  if (event === "pull_request") return { changed: full ? undefined : diff, measurementChanges: diff };
  // main への push は check だけ。実機テストは定期の全件が流す
  if (event === "push") return { changed: none, measurementChanges: none };
  if (isPeriodic({ event, cron, periodic })) {
    return { changed: sinceFull?.every(inertBaseChange) ? none : undefined, measurementChanges: none };
  }
  return { changed: undefined, measurementChanges: undefined };
}

async function githubApi(path: string, env: NodeJS.ProcessEnv): Promise<unknown> {
  const response = await fetch(`${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/${path}`, {
    headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json" },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/**
 * 直前に完了した main の全件（定期・夜間と、手動・管理プログラムの起動）が成功していれば、その head の SHA。
 * 変更がなくて実機テストを省いた実行の成功も、さらに前の成功と同じ内容なので認める。
 * 直前の実行が失敗していれば、変更がなくても流し直すため undefined。取り消された実行は飛ばす。
 */
export async function lastFullRunHead(env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  try {
    const pages = await Promise.all(["schedule", "workflow_dispatch"].map((event) =>
      githubApi(`actions/workflows/ci.yml/runs?event=${event}&branch=main&status=completed&per_page=20`, env))) as
      { workflow_runs: { id: number; head_sha: string; conclusion: string | null }[] }[];
    const runs = pages.flatMap((page) => page.workflow_runs);
    const latest = runs.filter(({ conclusion }) => conclusion !== "cancelled").sort((a, b) => b.id - a.id)[0];
    return latest?.conclusion === "success" ? latest.head_sha : undefined;
  } catch (error) {
    console.warn(`前回の全件を確認できなかったため、実機テストをすべて選択します。${error}`);
    return undefined;
  }
}

/**
 * PR に ci:full ラベルが今あるか。イベントに入っているラベルは再実行しても古いままなので、API で読む。
 * 確かめられなければ全件を流す。
 */
export async function hasFullLabel(pr: string | undefined, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  try {
    if (!pr || !/^\d+$/.test(pr)) throw new Error("PR の番号が不明");
    return (await githubApi(`issues/${pr}/labels?per_page=100`, env) as { name: string }[]).some(({ name }) => name === fullLabel);
  } catch (error) {
    console.warn(`PR のラベルを確認できなかったため、実機テストをすべて選択します。${error}`);
    return true;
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
 * PR の変更は第 1 親の CI が検証済みなので、合成で壊れうる `check` だけを流す。
 * 実機テストでしか出ない失敗は、マージ後の main の定期の全件で見つける（#1343）。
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
  if (!run) return { skip: false, reason: `第 1 親 ${parent} の最新の pull_request の CI が成功していない（${fullLabel} の PR では、全件に成功した印がない場合を含む）` };
  return { skip: true, head, parent, main, run };
}

/**
 * sha を head とする pull_request の CI の最新の実行が成功していれば、その URL を返す。
 * 失敗・取消・未完了・実行なしは undefined。API の失敗は例外。
 * 最新だけを見るのは、成功の後に再実行が失敗・実行中なら検証済みとみなさないため。
 * 実機テストをこの規則で省いた実行の成功も認める（その実行の第 1 親が検証済みのため）。
 * full（ci:full の PR）なら、全件に成功した印がある実行だけを認める。スモークの成功の後にラベルを付けた PR で、全件を必ず 1 回流すため（#1688）。
 */
export async function pullRequestVerified(head: string, env: NodeJS.ProcessEnv = process.env, full = false): Promise<string | undefined> {
  const { workflow_runs: runs } = await githubApi(`actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=100`, env) as {
    workflow_runs: { id: number; head_sha: string; event: string; status: string; conclusion: string | null; html_url: string }[];
  };
  const latest = runs.filter((run) => run.head_sha === head && run.event === "pull_request").sort((a, b) => b.id - a.id)[0];
  if (latest?.status !== "completed" || latest.conclusion !== "success") return undefined;
  if (!full) return latest.html_url;
  const { jobs } = await githubApi(`actions/runs/${latest.id}/jobs?per_page=100`, env) as {
    jobs: { name: string; steps?: { name: string; conclusion: string | null }[] }[];
  };
  const marked = jobs.some(({ name, steps }) => name === "servers / result"
    && steps?.some((step) => step.name === fullVerifiedStep && step.conclusion === "success"));
  return marked ? latest.html_url : undefined;
}

if (import.meta.main) {
  const event = process.env.GITHUB_EVENT_NAME;
  const base = process.env.BASE_SHA;
  const cron = process.env.SCHEDULE;
  const pullRequest = event === "pull_request";
  const diff = pullRequest ? changedPaths(base) : undefined;
  const full = pullRequest && await hasFullLabel(process.env.PR_NUMBER);
  const periodic = process.env.PERIODIC;
  const lastFull = isPeriodic({ event, cron, periodic }) ? await lastFullRunHead() : undefined;
  const { changed, measurementChanges } = selectChanges({ event, cron, periodic, diff, full, sinceFull: lastFull ? changedPaths(lastFull) : undefined });
  const quarantine = JSON.parse(readFileSync(new URL("./server-test-quarantine.json", import.meta.url), "utf8")) as Quarantine;
  const includeQuarantine = includesQuarantine(event, process.env.INCLUDE_QUARANTINE, cron);
  const groups = assign();
  const unmeasured = Object.entries(groups).filter(([group]) => !idGroups.some((id) => id === group))
    .flatMap(([, paths]) => paths).filter((path) => !durations.files[path]);
  if (unmeasured.length) {
    // 標準出力は matrix の JSON だけにする。Actions は標準エラーの注釈も読む。
    console.error(`::notice::${unmeasured.length} server test files use the default estimate. Update with: node tools/update-server-test-durations.ts <main run ID>... (${unmeasured.join(", ")})`);
  }
  const merge = pullRequest
    ? await mergeOnlyUpdate(process.env.HEAD_SHA, base, process.env.BASE_REF, (parent) => pullRequestVerified(parent, process.env, full))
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
  if (full && !merge?.skip) report(`${fullLabel} ラベルがあるため、実機テストの全件を流します。`);
  if (event === "push") report("main への push は check だけを流します。実機テストの全件は定期実行が流します（#1343）。");
  if (lastFull && changed?.length === 0) report(`前回成功した全件（${lastFull}）から Markdown 以外の変更がないため、実機テストを省きました（#1343）。`);
  const queue = pullRequest ? fullQueue(groups, changed, full, merge?.skip === true) : "";
  if (queue === "wait") report("実機テストの全件を流すので、順番を待ちます。管理プログラムが空きを見て始めます（#1689）。");
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `queue=${queue}\n`);
  const scenarios = loadScenarios();
  const javaRuns = javaScenarioRuns(scenarios.map(({ id }) => id), javaScenarioChanges(event, diff, full),
    new Set(scenarios.filter((s) => readGolden(s)).map(({ id }) => id)));
  const jobs = merge?.skip ? [] : planServerTests(groups, scenarios.map(({ id }) => id), changed, includeQuarantine, quarantine,
    loadPlaytestScenarios().map(({ id }) => id), durations, measurementChanges, javaRuns);
  const matrix = JSON.stringify({ include: jobs });
  console.log(matrix);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${matrix}\nhas_jobs=${jobs.length > 0}\nfull=${full}\n`);
}
