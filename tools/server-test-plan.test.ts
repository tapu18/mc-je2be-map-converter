import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadPlaytestScenarios, loadScenarios, readGolden } from "../packages/bridge/src/scenario/load.ts";
import { repoRoot } from "../packages/bridge/src/paths.ts";
import { assign, MEASUREMENT_TESTS } from "./server-test-groups.ts";
import { traceImports } from "./import-trace.ts";
import {
  balance, changedPaths, estimateSeconds, includesQuarantine, JAVA_SCENARIO_SOURCES, javaScenarioBasis, javaScenarioChanges, javaScenarioRuns,
  maxServerJobs, planServerTests, previousPushVerified, selectableChanges, type DurationTable,
} from "./server-test-plan.ts";

const scenarioSuite = "packages/bridge/src/scenario/scenarios.servers.test.ts";
const bridge = "packages/bridge/src/bridge.servers.test.ts";
const launcher = "poc/launcher/launcher.servers.test.ts";
const dimension = "poc/launcher/dimension.servers.test.ts";
const performance = "poc/repeat-performance/performance.servers.test.ts";
const groups = { scenarios: [scenarioSuite], bridge: [bridge], "poc-a": [dimension], misc: [launcher], performance: [performance] };
const empty = { files: {}, scenarios: {} };
const idSeconds = { scenarios: 30, playtest: 25 };
const estimates: DurationTable = { defaultSeconds: 60, targetSeconds: 300, idSeconds, scenarioJavaSeconds: 12, ids: { scenarios: {}, playtest: {} }, files: {} };
afterEach(() => vi.unstubAllGlobals());

describe("server-test matrix", () => {
  it("selects from an explicitly fetched event base even when it is outside the shallow checkout", () => {
    const dir = mkdtempSync(join(tmpdir(), "server-plan-"));
    const source = join(dir, "source");
    const clone = join(dir, "clone");
    const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    try {
      mkdirSync(source);
      git(source, "init");
      git(source, "config", "user.email", "test@example.com");
      git(source, "config", "user.name", "Test");
      writeFileSync(join(source, "README.md"), "base");
      git(source, "add", ".");
      git(source, "commit", "-m", "base");
      const base = git(source, "rev-parse", "HEAD");
      git(source, "branch", "event-base", base);
      mkdirSync(join(source, "docs"));
      writeFileSync(join(source, "docs", "change.md"), "docs");
      git(source, "add", ".");
      git(source, "commit", "-m", "docs");
      git(dir, "clone", "--depth=1", `file://${source}`, clone);
      expect(changedPaths(base, clone)).toBeUndefined();
      expect(planServerTests(groups, ["scores/a"], changedPaths(base, clone), false, empty).length).toBeGreaterThan(0);
      git(clone, "fetch", "--no-tags", "--depth=1", "origin", base);
      expect(planServerTests(groups, ["scores/a"], changedPaths(base, clone), false, empty)).toEqual([]);
      mkdirSync(join(source, "poc", "launcher"), { recursive: true });
      writeFileSync(join(source, "poc", "launcher", "change.txt"), "test");
      git(source, "add", ".");
      git(source, "commit", "-m", "poc");
      git(clone, "fetch", "--depth=1", "origin", "HEAD");
      git(clone, "checkout", "--detach", "FETCH_HEAD");
      expect(planServerTests(groups, ["scores/a"], changedPaths(base, clone), false, empty).flatMap(({ files }) => files)).toEqual([dimension, launcher]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("includes quarantine on schedule or explicit manual request only", () => {
    expect(includesQuarantine("schedule", undefined)).toBe(true);
    expect(includesQuarantine("workflow_dispatch", "true")).toBe(true);
    expect(includesQuarantine("workflow_dispatch", "false")).toBe(false);
    expect(includesQuarantine("pull_request", "true")).toBe(false);
    expect(includesQuarantine("push", undefined)).toBe(false);
  });
  it("selects the changed scenario and the test files for one PoC family across groups", () => {
    const jobs = planServerTests(groups, ["scores/a", "scores/ab"], [
      "scenarios/scores/a.java.1.20.6.json", "poc/launcher/pack/manifest.json", "docs/workflow.md",
    ], false, empty);
    expect(jobs.flatMap(({ files }) => files)).toEqual([scenarioSuite, dimension, launcher]);
    expect(jobs.flatMap(({ scenarios }) => scenarios)).toEqual(["scores/a"]);
  });

  it("skips docs-only changes and selects everything for shared or unknown paths", () => {
    expect(planServerTests(groups, ["scores/a"], ["docs/workflow.md", "README.md"], false, empty)).toEqual([]);
    for (const changed of [undefined, ["packages/core/src/index.ts"], [".github/workflows/ci.yml"], ["poc/shared/new.ts"]]) {
      const jobs = planServerTests(groups, ["scores/a"], changed, false, empty);
      expect(jobs.flatMap(({ files }) => files)).toEqual([bridge, scenarioSuite, dimension, launcher, performance]);
    }
  });

  it("runs server tests for data files under docs/ even alongside Markdown", () => {
    const report = "packages/bridge/src/block-placement-report.servers.test.ts";
    const testGroups = { ...groups, bridge: [bridge, report] };
    const select = (changed: string[]) => planServerTests(testGroups, ["scores/a"], changed, false, empty).flatMap(({ files }) => files);
    expect(select(["docs/compatibility.jsonl"])).toContain(report);
    expect(select(["docs/workflow.md", "docs/compatibility.jsonl"])).toContain(report);
    expect(select(["docs/workflow.md", "docs/compatibility/README.md"])).toEqual([]);
  });

  it("shards 150 scenarios without omitting or duplicating any IDs", () => {
    const ids = Array.from({ length: 150 }, (_, i) => `scores/${i}`);
    const jobs = planServerTests(groups, ids, undefined, false, empty, [], estimates);
    expect(Math.max(...jobs.map((job) => estimateSeconds(job, estimates)))).toBeLessThanOrEqual(330);
    // ID 順で隣り合うシナリオは別のジョブに入る
    expect(jobs.filter(({ scenarios }) => scenarios.includes("scores/0") && scenarios.includes("scores/1"))).toEqual([]);
    expect(jobs.flatMap(({ scenarios }) => scenarios).sort()).toEqual([...ids].sort());
  });

  it("spreads slow scenario and playtest IDs by their own measured seconds (#1226)", () => {
    const playtest = "packages/bridge/src/playtest.servers.test.ts";
    const slow = ["scores/a", "scores/b", "scores/c"];
    const table: DurationTable = { ...estimates, ids: {
      scenarios: Object.fromEntries(slow.map((id) => [id, { seconds: 140, javaSeconds: 70 }])),
      playtest: { "convert/slow": { seconds: 140 } },
    } };
    const ids = [...slow, "scores/new"];
    const plan = (javaRuns?: ReadonlySet<string>) => planServerTests({ scenarios: [scenarioSuite], playtest: [playtest] }, ids, undefined, false, empty,
      ["convert/slow"], table, undefined, javaRuns);
    const jobs = plan();
    // 遅い 4 件（560 秒）は 2 ジョブに 2 件ずつ分かれ、実測のない ID は平均の 30 秒で数える
    expect(jobs.map((job) => job.scenarios.filter((id) => slow.includes(id)).length + job.playtests.length)).toEqual([2, 2]);
    expect(jobs.map((job) => estimateSeconds(job, table)).sort()).toEqual([280, 310]);
    // Java の照合を省いた分は、その ID の Java の秒数を引く
    expect(plan(new Set()).reduce((sum, job) => sum + estimateSeconds(job, table), 0)).toBe(3 * 70 + 18 + 140);
    const javaOnly = { ...table, ids: { scenarios: { "scores/a": { seconds: 20, javaSeconds: 20 } }, playtest: {} } };
    expect(planServerTests(groups, ["scores/a"], ["scenarios/scores/a.json"], false, empty, [], javaOnly, undefined, new Set())
      .map((job) => estimateSeconds(job, javaOnly))).toEqual([1]);
    const invalid = { ...table, ids: { scenarios: {}, playtest: { "convert/slow": { seconds: 0 } } } };
    expect(() => planServerTests(groups, ["scores/a"], undefined, false, empty, [], invalid)).toThrow(/Invalid/);
  });

  it("raises the target only as far as needed to keep the matrix within the runner limit", () => {
    const files = Array.from({ length: 60 }, (_, i) => `packages/bridge/src/test-${String(i).padStart(2, "0")}.servers.test.ts`);
    const ids = Array.from({ length: 200 }, (_, i) => `scores/${i}`);
    const quarantine = { files: { [files[0]!]: 108 }, scenarios: {} };
    const jobs = planServerTests({ ...groups, bridge: files }, ids, undefined, false, quarantine, [], estimates);
    expect(jobs).toHaveLength(maxServerJobs);
    expect(jobs.flatMap(({ scenarios }) => scenarios).sort()).toEqual([...ids].sort());
    expect(jobs.flatMap((job) => job.files).filter((path) => files.includes(path)).sort()).toEqual(files.slice(1));
    const loads = jobs.map((job) => estimateSeconds(job, estimates));
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(60);
    // 夜間の隔離ジョブは上限の外で、通常のジョブの分け方を変えない
    const nightly = planServerTests({ ...groups, bridge: files }, ids, undefined, true, quarantine, [], estimates);
    expect(nightly.slice(0, maxServerJobs)).toEqual(jobs);
    expect(nightly.slice(maxServerJobs).map(({ name }) => name)).toEqual(["quarantine-mixed-1"]);
  });

  it("stops when solo files alone exceed the limit", () => {
    const files = Array.from({ length: 25 }, (_, i) => `poc/solo-${i}/a.servers.test.ts`);
    const table = { ...estimates, files: Object.fromEntries(files.map((path) => [path, { seconds: 10, solo: true }])) };
    expect(planServerTests({ ...groups, misc: files }, [], undefined, false, empty, [], table).flatMap((job) => job.files)).toEqual(expect.arrayContaining(files));
  });

  it("plans unknown bridge files using the default estimate without omissions", () => {
    const files = Array.from({ length: 41 }, (_, i) => `packages/bridge/src/test-${String(i).padStart(2, "0")}.servers.test.ts`);
    const grammar = "packages/bridge/src/versioned-grammar.servers.test.ts";
    const testGroups = { ...groups, grammar: [grammar], bridge: files };
    const changed = ["packages/core/src/index.ts"];
    const jobs = planServerTests(testGroups, ["scores/a"], changed, false, empty, [], estimates);
    expect(jobs.flatMap((job) => job.files).filter((path) => files.includes(path)).sort()).toEqual(files);
    expect(jobs.filter((job) => job.files.includes(grammar)).map(({ name, group, files }) => [name, group, files])).toEqual([["grammar-1", "grammar", [grammar]]]);
  });

  it("balances quarantined jobs separately", () => {
    const files = Array.from({ length: 26 }, (_, i) => `packages/bridge/src/test-${String(i).padStart(2, "0")}.servers.test.ts`);
    const testGroups = { scenarios: [scenarioSuite], bridge: files };
    const quarantine = { files: Object.fromEntries(files.slice(0, 13).map((path) => [path, 108])), scenarios: {} };
    const jobs = planServerTests(testGroups, [], undefined, true, quarantine, [], estimates);
    expect(jobs.map(({ name, files, quarantine }) => [name, files.length, quarantine])).toEqual([
      ["mixed-1", 5, false], ["mixed-2", 4, false], ["mixed-3", 4, false],
      ["quarantine-mixed-1", 5, true], ["quarantine-mixed-2", 4, true], ["quarantine-mixed-3", 4, true],
    ]);
    expect(jobs.filter(({ quarantine }) => !quarantine).flatMap(({ files }) => files).sort()).toEqual(files.slice(13));
    expect(jobs.filter(({ quarantine }) => quarantine).flatMap(({ files }) => files).sort()).toEqual(files.slice(0, 13));
  });

  it("splits playtest by scenario ID without omissions and isolates its quarantined shards", () => {
    const playtest = "packages/bridge/src/playtest.servers.test.ts";
    const testGroups = { scenarios: [scenarioSuite], playtest: [playtest] };
    const ids = Array.from({ length: 31 }, (_, i) => `convert/${i}`);
    const plan = (changed: string[] | undefined, nightly = false, quarantine = empty) =>
      planServerTests(testGroups, ["scores/a"], changed, nightly, quarantine, ids, estimates);
    const jobs = plan(undefined);
    expect(jobs.map(({ playtests }) => playtests.length)).toEqual([9, 11, 11]);
    expect(jobs.flatMap(({ playtests }) => playtests).sort()).toEqual([...ids].sort());
    // シナリオ ID と playtest ID は別々に渡し、ファイルは 1 ジョブに 1 回だけ並べる
    expect(jobs[0]).toMatchObject({ files: [playtest, scenarioSuite], scenarios: ["scores/a"] });
    expect(jobs[1]).toMatchObject({ files: [playtest], scenarios: [] });
    expect(plan(["docs/workflow.md"])).toEqual([]);
    const isolated = { files: { [playtest]: 655 }, scenarios: {} };
    expect(plan(undefined, false, isolated).flatMap(({ playtests }) => playtests)).toEqual([]);
    expect(plan(undefined, true, isolated).map(({ name, playtests, quarantine }) => [name, playtests.length, quarantine])).toEqual([
      ["mixed-1", 0, false], ["quarantine-mixed-1", 11, true], ["quarantine-mixed-2", 10, true], ["quarantine-mixed-3", 10, true],
    ]);
    expect(() => planServerTests(testGroups, ["scores/a"], undefined, false, empty)).toThrow(/playtest scenario IDs/);
  });

  it("balances misc files by duration without omissions", () => {
    const files = ["a", "b", "c", "d"].map((name) => `poc/${name}/${name}.servers.test.ts`);
    const table = { ...estimates, files: {
      [files[0]!]: { seconds: 200 }, [files[1]!]: { seconds: 130 }, [files[2]!]: { seconds: 100 },
    } };
    const jobs = planServerTests({ scenarios: [scenarioSuite], misc: files }, [], undefined, false, empty, [], table);
    expect(jobs.map(({ name, files }) => [name, files])).toEqual([["mixed-1", [files[0], files[3]]], ["mixed-2", [files[1], files[2]]]]);
  });

  /** 製品のコードだけを変えたときの選択。計測専用の PoC を除く全件になる */
  const productChange = ["packages/core/src/index.ts"];

  it("selects measurement PoCs by their own directory, the servers and the test harness, not by product changes", () => {
    const measured = "poc/vanilla/a.servers.test.ts";
    const product = "poc/vanilla/product.servers.test.ts";
    const testGroups = { scenarios: [scenarioSuite], bridge: [bridge], measurement: [measured], misc: [launcher, product] };
    const select = (changed: string[] | undefined, measurementChanges = changed) =>
      planServerTests(testGroups, ["scores/a"], changed, false, empty, [], estimates, measurementChanges).flatMap(({ files }) => files).sort();
    const normal = [bridge, scenarioSuite, launcher, product].sort();
    const full = [...normal, measured].sort();
    for (const path of ["packages/core/src/index.ts", "packages/converter/src/cli.ts", "packages/runtime-host/src/main.ts", "tools/setup-servers.ts", "docs/compatibility.jsonl"]) {
      expect(select([path]), path).toEqual(normal);
    }
    for (const path of ["tools/servers.json", "packages/converter/src/bedrock-target.ts", "packages/bridge/src/java.ts", "packages/bridge-pack/src/main.ts", "tools/server-test-plan.ts", ".github/workflows/ci.yml", "poc/shared/new.ts"]) {
      expect(select([path]), path).toEqual(full);
    }
    // 夜間・手動実行と、差分を取得できないとき
    expect(select(undefined)).toEqual(full);
    expect(select(["poc/vanilla/results.json"])).toEqual([measured, product]);
    expect(select(["poc/vanilla/results.json", "packages/core/src/index.ts"])).toEqual(full);
    expect(select(["docs/workflow.md"])).toEqual([]);
    expect(select(["scenarios/scores/a.json"])).toEqual([scenarioSuite]);
    // push は通常のテストを全件にし、計測は差分で選ぶ
    const push = (...changed: string[]) => planServerTests(testGroups, ["scores/a"], undefined, false, empty, [], estimates, changed).flatMap(({ files }) => files).sort();
    expect(push("packages/core/src/index.ts")).toEqual(normal);
    expect(push("tools/servers.json")).toEqual(full);
  });

  it("lists only PoCs that never run product code as measurements", () => {
    const versionConstant = /^import \{ SCRIPT_API_VERSION \} from "@je2be\/converter";$/m;
    // テストと、そこから名前で参照する同じ PoC のファイル（import と、esbuild で束ねる probe.ts など）をたどる
    const productUses = (path: string, seen = new Set<string>()): string[] => {
      if (seen.has(path)) return [];
      seen.add(path);
      // パックの依存に書く固定版の定数だけは読んでよい（#1278）。変更は measurementBasis が拾う
      const source = readFileSync(join(repoRoot, path), "utf8").replace(versionConstant, "");
      const uses = source.match(/@je2be\/(?:core|converter|runtime-host)|packages\/(?:core|converter|runtime-host)|convertWorld|buildConvertedWorld|runBedrock/g) ?? [];
      const next = [...source.matchAll(/["'`]([\w./-]+\.[jt]s)["'`]/g)].flatMap(([, name]) => {
        const target = join(dirname(path), name!);
        return [target, target.replace(/\.js$/, ".ts")].filter((file) => file.startsWith("poc/") && existsSync(join(repoRoot, file)));
      });
      return [...uses.map((use) => `${path}: ${use}`), ...next.flatMap((file) => productUses(file, seen))];
    };
    // 起動時のワールドを組み立てるために core の NBT の補助だけを使う、負荷の計測
    const benchmarks = ["poc/repeat-density/density.servers.test.ts", "poc/repeat-performance/performance.servers.test.ts"];
    const real = assign();
    expect(real.measurement).toEqual([...MEASUREMENT_TESTS].sort());
    expect(real.measurement!.filter((path) => !benchmarks.includes(path)).flatMap((path) => productUses(path))).toEqual([]);
    for (const path of benchmarks) expect(new Set(productUses(path))).toEqual(new Set([`${path}: @je2be/core`]));
    // 製品のコードを動かす PoC は通常の全件に残る。probe.ts だけが製品のコードを読むものも見つける
    for (const path of ["poc/item-frame/bedrock.servers.test.ts", "poc/crafting-recipes/tier3-craft-list.servers.test.ts",
      "poc/state-commit-cost/commit-cost.servers.test.ts", "poc/chiseled-bookshelf/bedrock.servers.test.ts"]) {
      expect(productUses(path), path).not.toEqual([]);
      expect(real.misc).toContain(path);
    }
  });

  it("fits the repository's full run into one wave, each job within the 12-minute target", () => {
    const real = assign();
    const ids = loadPlaytestScenarios().map(({ id }) => id);
    const scenarios = loadScenarios().map(({ id }) => id);
    const jobs = planServerTests(real, scenarios, productChange, false, empty, ids);
    expect(jobs.length).toBeLessThanOrEqual(maxServerJobs);
    // ジョブの準備は CI の実測で 22〜46 秒。余裕を見て 60 秒とする（docs/workflow.md の「CI の時間予算」）
    const over = jobs.filter((job) => estimateSeconds(job) + 60 > 12 * 60).map((job) => `${job.name}: ${estimateSeconds(job)}s`);
    expect(over, "見積もりが 12 分目安を超えた。所要時間表を更新し、テストの短縮か枠の見直しを Issue で相談する").toEqual([]);
    expect(jobs.flatMap((job) => job.scenarios).sort()).toEqual([...scenarios].sort());
    expect(jobs.flatMap((job) => job.playtests).sort()).toEqual([...ids].sort());
    expect([...new Set(jobs.flatMap((job) => job.files))].sort()).toEqual(
      Object.entries(real).filter(([group]) => group !== "measurement").flatMap(([, paths]) => paths).sort());
    // 計測専用の PoC も加えた全件（夜間、サーバーの版上げ、検証基盤の変更）は、PR の予算 15 分に収める
    const everything = planServerTests(real, scenarios, undefined, false, empty, ids);
    expect(everything.length).toBeLessThanOrEqual(maxServerJobs);
    expect(everything.filter((job) => estimateSeconds(job) + 60 > 15 * 60).map(({ name }) => name)).toEqual([]);
    expect([...new Set(everything.flatMap((job) => job.files))].sort()).toEqual(Object.values(real).flat().sort());
    // ID を渡さずにスイートを走らせると全件が動くため、ファイルと ID は必ず組にする
    for (const job of jobs) {
      expect(job.files.includes(real.scenarios![0]!)).toBe(job.scenarios.length > 0);
      expect(job.files.includes(real.playtest![0]!)).toBe(job.playtests.length > 0);
    }
  });

  it("skips server tests on push only for docs-only changes after a verified push", () => {
    const plan = (event: string, diff: string[] | undefined, verified: boolean) =>
      planServerTests(groups, ["scores/a"], selectableChanges(event, diff, verified), false, empty).flatMap(({ files }) => files);
    const full = [bridge, scenarioSuite, dimension, launcher, performance];
    const docs = ["docs/workflow.md", "README.md"];
    expect(plan("push", docs, true)).toEqual([]);
    expect(plan("push", docs, false)).toEqual(full);
    expect(plan("push", undefined, true)).toEqual(full);
    for (const path of ["packages/core/src/index.ts", "docs/compatibility.jsonl", "scenarios/scores/a.json", "poc/launcher/a.txt"]) {
      expect(plan("push", [...docs, path], true)).toEqual(full);
    }
    for (const event of ["schedule", "workflow_dispatch"]) expect(plan(event, docs, true)).toEqual(full);
    expect(plan("pull_request", docs, false)).toEqual([]);
    expect(plan("pull_request", ["scenarios/scores/a.json"], false)).toEqual([scenarioSuite]);
  });

  it("treats the previous push as verified only when its CI succeeded", async () => {
    const env = { GITHUB_API_URL: "https://api.github.com", GITHUB_REPOSITORY: "owner/repo", GITHUB_TOKEN: "token" };
    const base = "a".repeat(40);
    const answer = (...conclusions: (string | null)[]) => ({ ok: true, json: async () => ({ workflow_runs: conclusions.map((conclusion) => ({ conclusion })) }) });
    const fetcher = vi.fn().mockResolvedValueOnce(answer("success")).mockResolvedValueOnce(answer("cancelled"))
      .mockResolvedValueOnce(answer(null)).mockResolvedValueOnce(answer()).mockResolvedValueOnce({ ok: false, status: 403 });
    vi.stubGlobal("fetch", fetcher);
    const results: boolean[] = [];
    for (let i = 0; i < 5; i++) results.push(await previousPushVerified(base, env));
    expect(results).toEqual([true, false, false, false, false]);
    expect(fetcher.mock.calls[0]![0]).toContain(`event=push&branch=main&head_sha=${base}`);
  });

  it("balances durations deterministically and isolates long or explicitly solo files", () => {
    const table = { ...estimates, targetSeconds: 180, files: {
      long: { seconds: 200 }, solo: { seconds: 30, solo: true },
      a: { seconds: 120 }, b: { seconds: 100 }, c: { seconds: 80 },
    } };
    const files = ["a", "b", "c", "new", "long", "solo"];
    const shards = (paths: string[], of: DurationTable) => balance(paths.map((path) => ({ group: "misc", path })), of).map((shard) => shard.map(({ path }) => path).sort());
    expect(shards(files, table)).toEqual([["long"], ["solo"], ["a", "new"], ["b", "c"]]);
    expect(shards([...files].reverse(), table)).toEqual(shards(files, table));
    expect(shards([], table)).toEqual([]);
    expect(() => shards(files, { ...table, defaultSeconds: 0 })).toThrow(/Invalid/);
    expect(() => shards(files, { ...table, files: { a: { seconds: -1 } } })).toThrow(/Invalid/);
  });

  it("runs quarantined files and scenarios only in isolated nightly jobs", () => {
    const quarantine = { files: { [bridge]: 108 }, scenarios: { "scores/a": 108 } };
    const active = planServerTests(groups, ["scores/a", "scores/b"], undefined, false, quarantine);
    const nightly = planServerTests(groups, ["scores/a", "scores/b"], undefined, true, quarantine);
    expect(active.flatMap(({ files }) => files)).not.toContain(bridge);
    expect(active.flatMap(({ scenarios }) => scenarios)).toEqual(["scores/b"]);
    expect(nightly.filter(({ quarantine: isolated }) => !isolated)).toEqual(active);
    const isolated = nightly.filter(({ quarantine: isolated }) => isolated);
    expect(isolated.flatMap(({ files }) => files)).toEqual([bridge, scenarioSuite]);
    expect(isolated.flatMap(({ scenarios }) => scenarios)).toEqual(["scores/a"]);
    expect(() => planServerTests(groups, ["scores/a"], undefined, true, { ...quarantine, files: { missing: 108 } })).toThrow(/Invalid quarantine entry/);
  });

  it("keeps the repository's quarantined entries out of the normal jobs and in the isolated ones", () => {
    const quarantine = JSON.parse(readFileSync(join(repoRoot, "tools/server-test-quarantine.json"), "utf8")) as { files: Record<string, number>; scenarios: Record<string, number> };
    // 変更と無関係な PR を落とし続けた揺れ（#1278）。解除は追跡 Issue の完了条件
    expect(quarantine).toMatchObject({ files: {}, scenarios: { "datapack/decorated-pot": 1230 } });
    const real = assign();
    const scenarios = loadScenarios().map(({ id }) => id);
    const ids = loadPlaytestScenarios().map(({ id }) => id);
    for (const nightly of [false, true]) {
      const jobs = planServerTests(real, scenarios, undefined, nightly, quarantine, ids);
      const normal = jobs.filter((job) => !job.quarantine);
      const isolated = jobs.filter((job) => job.quarantine);
      for (const path of Object.keys(quarantine.files)) {
        expect(normal.flatMap(({ files }) => files)).not.toContain(path);
        expect(isolated.flatMap(({ files }) => files).includes(path)).toBe(nightly);
      }
      for (const id of Object.keys(quarantine.scenarios)) {
        expect(normal.flatMap(({ scenarios }) => scenarios)).not.toContain(id);
        expect(isolated.flatMap(({ scenarios }) => scenarios).includes(id)).toBe(nightly);
      }
      if (!nightly) expect(isolated).toEqual([]);
    }
  });
});

describe("scenario Java checks on pull requests (#1331)", () => {
  const ids = ["scores/a", "scores/b", "scores/new"];
  const goldens = new Set(["scores/a", "scores/b"]);
  const product = "packages/converter/src/cli.ts";
  /** シナリオの全件（BE）と、Java を省く ID */
  const plan = (event: string, diff: string[] | undefined) => {
    const jobs = planServerTests(groups, ids, selectableChanges(event, diff, false), false, empty, [], estimates, diff,
      javaScenarioRuns(ids, javaScenarioChanges(event, diff), goldens));
    return { scenarios: jobs.flatMap(({ scenarios }) => scenarios).sort(), skipJava: jobs.flatMap(({ skipJava }) => skipJava).sort() };
  };

  it("skips Java for unchanged scenarios with golden data when only product code outside the Java side changes", () => {
    for (const path of [product, "packages/runtime-host/src/main.ts", "packages/core/src/runtime/command-chain.ts", "scenarios/tier3/bedrock-rewrite.ts", "docs/compatibility.jsonl"]) {
      expect(plan("pull_request", [path]), path).toEqual({ scenarios: ids, skipJava: ["scores/a", "scores/b"] });
    }
  });

  it("runs Java only for the scenarios whose definition or golden data changed", () => {
    expect(plan("pull_request", [product, "scenarios/scores/a.json"])).toEqual({ scenarios: ids, skipJava: ["scores/b"] });
    expect(plan("pull_request", [product, "scenarios/scores/b.java.json"])).toEqual({ scenarios: ids, skipJava: ["scores/a"] });
    // シナリオだけの変更は、そのシナリオだけを両方流す
    expect(plan("pull_request", ["scenarios/scores/a.json"])).toEqual({ scenarios: ["scores/a"], skipJava: [] });
    // 削除した正解データも変更として拾う（BE も CI で失敗する）
    expect(javaScenarioRuns(ids, [product, "scenarios/scores/b.java.json"], new Set(["scores/a"]))).toEqual(new Set(["scores/b", "scores/new"]));
  });

  it("runs Java for scenarios without golden data so that CI fails", () => {
    expect(javaScenarioRuns(ids, [product], goldens)).toEqual(new Set(["scores/new"]));
  });

  it("runs every Java check when the servers, the test harness or the Java side's product code changes", () => {
    for (const path of ["tools/servers.json", ".github/workflows/ci.yml", "packages/bridge/src/java.ts", "packages/bridge/src/scenario/run-java.ts",
      "packages/bridge-pack/src/main.ts", "tools/server-test-plan.ts", "packages/converter/src/bedrock-target.ts",
      "packages/core/src/nbt/nbt.ts", "packages/core/src/command/snbt.ts", "packages/converter/src/java-world.ts", "tools/setup-servers.ts",
      "package-lock.json", "vitest.servers.config.ts"]) {
      expect(javaScenarioBasis(path), path).toBe(true);
      expect(plan("pull_request", [product, path]), path).toEqual({ scenarios: ids, skipJava: [] });
    }
  });

  it("runs every Java check when the diff is unavailable, on push to main, nightly and manual runs", () => {
    expect(plan("pull_request", undefined)).toEqual({ scenarios: ids, skipJava: [] });
    for (const event of ["push", "schedule", "workflow_dispatch"]) {
      expect(javaScenarioChanges(event, [product]), event).toBeUndefined();
      expect(plan(event, [product]), event).toEqual({ scenarios: ids, skipJava: [] });
    }
  });

  it("covers every product file the Java check imports, so a new dependency fails here", () => {
    // Java の照合の本体と、サーバー一式の取得から import をたどる。検証基盤の外のファイルは一覧と一致しなければならない
    const traced = traceImports(["packages/bridge/src/scenario/java-golden.ts", "tools/setup-servers.ts"], repoRoot);
    expect(traced).toContain("packages/core/src/nbt/nbt.ts");
    expect(traced).toContain("packages/core/src/command/snbt.ts");
    const outside = [...traced].filter((path) => !javaScenarioBasis(path) || JAVA_SCENARIO_SOURCES.includes(path)).sort();
    expect(outside, "Java の照合が使う製品のコードが変わった。tools/server-test-plan.ts の JAVA_SCENARIO_SOURCES を直す").toEqual([...JAVA_SCENARIO_SOURCES].sort());
    // 変換や BE の処理は含まない
    for (const path of ["packages/converter/src/convert.ts", "packages/bridge/src/scenario/run.ts", "packages/bridge/src/bedrock.ts"]) {
      expect(traced.has(path), path).toBe(false);
    }
    // テストの Java の照合は java-golden.ts だけを呼ぶ
    const suite = readFileSync(join(repoRoot, scenarioSuite), "utf8");
    expect(suite).toMatch(/it\("java matches the golden data", \(\) => checkJavaGolden\(s, version\)\)/);
    expect(suite.match(/java matches the golden data/g)).toHaveLength(1);
  });

  it("traces named imports through re-exports to the declaring file and its own imports", () => {
    const dir = mkdtempSync(join(tmpdir(), "import-trace-"));
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    try {
      write("packages/core/package.json", JSON.stringify({ exports: { ".": "./src/index.ts" } }));
      write("packages/core/src/index.ts", 'export * from "./a.ts";\nexport { b as renamed } from "./b.ts";\nexport * from "./unused.ts";\n');
      write("packages/core/src/a.ts", 'import { helper } from "./helper.ts";\nexport const x = 1, a = helper;\n');
      write("packages/core/src/helper.ts", 'import data from "./data.json" with { type: "json" };\nexport function helper() { return data; }\n');
      write("packages/core/src/data.json", "{}");
      write("packages/core/src/b.ts", "export function b() {}\n");
      write("packages/core/src/unused.ts", 'import { b } from "./b.ts";\nexport const unused = b;\n');
      write("packages/core/src/types.ts", "export type T = number;\n");
      write("root.ts", 'import { a, renamed, type T } from "@je2be/core";\nimport type { T as U } from "./packages/core/src/types.ts";\nimport { readFileSync } from "node:fs";\n');
      expect([...traceImports(["root.ts"], dir)].sort()).toEqual([
        "packages/core/src/a.ts", "packages/core/src/b.ts", "packages/core/src/data.json", "packages/core/src/helper.ts", "root.ts",
      ]);
      write("root.ts", 'import * as core from "@je2be/core";\n');
      expect(traceImports(["root.ts"], dir)).toContain("packages/core/src/unused.ts");
      write("root.ts", 'import { missing } from "@je2be/core";\n');
      expect(() => traceImports(["root.ts"], dir)).toThrow(/cannot find missing/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reduces the repository's planned runner time for a product-only PR without dropping BE checks", () => {
    const real = assign();
    const scenarios = loadScenarios();
    const scenarioIds = scenarios.map(({ id }) => id);
    const playtests = loadPlaytestScenarios().map(({ id }) => id);
    const javaRuns = javaScenarioRuns(scenarioIds, [product], new Set(scenarios.filter((s) => readGolden(s)).map(({ id }) => id)));
    const full = planServerTests(real, scenarioIds, [product], false, empty, playtests);
    const skipped = planServerTests(real, scenarioIds, [product], false, empty, playtests, undefined, [product], javaRuns);
    const total = (jobs: typeof full) => jobs.reduce((sum, job) => sum + estimateSeconds(job), 0);
    expect(skipped.flatMap(({ scenarios }) => scenarios).sort()).toEqual([...scenarioIds].sort());
    expect(skipped.flatMap(({ skipJava }) => skipJava).length).toBeGreaterThan(scenarioIds.length * 0.9);
    for (const job of skipped) expect(job.skipJava.every((id) => job.scenarios.includes(id))).toBe(true);
    expect(total(skipped)).toBeLessThan(total(full) - 0.9 * scenarioIds.length * 12);
    expect(skipped.length).toBeLessThanOrEqual(full.length);
  });
});
