import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPlaytestScenarios, loadScenarios } from "../packages/bridge/src/scenario/load.ts";
import { assign } from "./server-test-groups.ts";
import { balanceFiles, changedPaths, includesQuarantine, planServerTests } from "./server-test-plan.ts";

const scenarioSuite = "packages/bridge/src/scenario/scenarios.servers.test.ts";
const bridge = "packages/bridge/src/bridge.servers.test.ts";
const launcher = "poc/launcher/launcher.servers.test.ts";
const dimension = "poc/launcher/dimension.servers.test.ts";
const performance = "poc/repeat-performance/performance.servers.test.ts";
const groups = { scenarios: [scenarioSuite], bridge: [bridge], "poc-a": [dimension], misc: [launcher], performance: [performance] };
const empty = { files: {}, scenarios: {} };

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
    expect(jobs.flatMap(({ files }) => files)).toEqual([dimension, launcher, scenarioSuite]);
    expect(jobs.flatMap(({ scenarios }) => scenarios)).toEqual(["scores/a"]);
  });

  it("skips docs-only changes and selects everything for shared or unknown paths", () => {
    expect(planServerTests(groups, ["scores/a"], ["docs/workflow.md", "README.md"], false, empty)).toEqual([]);
    for (const changed of [undefined, ["packages/core/src/index.ts"], [".github/workflows/ci.yml"], ["poc/shared/new.ts"]]) {
      const jobs = planServerTests(groups, ["scores/a"], changed, false, empty);
      expect(jobs.flatMap(({ files }) => files)).toEqual([bridge, dimension, launcher, performance, scenarioSuite]);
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
    const jobs = planServerTests(groups, ids, undefined, false, empty).filter(({ group }) => group === "scenarios");
    expect(jobs).toHaveLength(15);
    expect(Math.max(...jobs.map(({ scenarios }) => scenarios.length))).toBe(10);
    expect(jobs.flatMap(({ scenarios }) => scenarios)).toEqual(ids);
  });

  it("plans unknown bridge files using the default estimate without omissions", () => {
    const files = Array.from({ length: 41 }, (_, i) => `packages/bridge/src/test-${String(i).padStart(2, "0")}.servers.test.ts`);
    const grammar = "packages/bridge/src/versioned-grammar.servers.test.ts";
    const testGroups = { ...groups, grammar: [grammar], bridge: files };
    const changed = ["packages/core/src/index.ts"];
    const jobs = planServerTests(testGroups, ["scores/a"], changed, false, empty);
    const shards = jobs.filter(({ group }) => group === "bridge");
    expect(shards).toHaveLength(9);
    expect(shards.flatMap(({ files }) => files).sort()).toEqual(files);
    expect(jobs.find(({ name }) => name === "grammar-1")?.files).toEqual([grammar]);
  });

  it("balances quarantined jobs separately", () => {
    const files = Array.from({ length: 26 }, (_, i) => `packages/bridge/src/test-${String(i).padStart(2, "0")}.servers.test.ts`);
    const testGroups = { ...groups, bridge: files };
    const quarantine = { files: Object.fromEntries(files.slice(0, 13).map((path) => [path, 108])), scenarios: {} };
    const jobs = planServerTests(testGroups, [], undefined, true, quarantine).filter(({ group }) => group === "bridge");
    expect(jobs.map(({ name, files, quarantine }) => [name, files.length, quarantine])).toEqual([
      ["bridge-1", 5, false], ["bridge-2", 4, false], ["bridge-3", 4, false],
      ["quarantine-bridge-1", 5, true], ["quarantine-bridge-2", 4, true], ["quarantine-bridge-3", 4, true],
    ]);
    expect(jobs.filter(({ quarantine }) => !quarantine).flatMap(({ files }) => files).sort()).toEqual(files.slice(13));
    expect(jobs.filter(({ quarantine }) => quarantine).flatMap(({ files }) => files).sort()).toEqual(files.slice(0, 13));
  });

  it("splits playtest by scenario ID without omissions and isolates its quarantined shards", () => {
    const playtest = "packages/bridge/src/playtest.servers.test.ts";
    const testGroups = { ...groups, playtest: [playtest] };
    const ids = Array.from({ length: 31 }, (_, i) => `convert/${i}`);
    const plan = (changed: string[] | undefined, nightly = false, quarantine = empty) =>
      planServerTests(testGroups, ["scores/a"], changed, nightly, quarantine, ids).filter(({ group }) => group === "playtest");
    const jobs = plan(undefined);
    expect(jobs.map(({ name, files, scenarios }) => [name, files, scenarios.length])).toEqual([
      ["playtest-1", [playtest], 12], ["playtest-2", [playtest], 12], ["playtest-3", [playtest], 7],
    ]);
    expect(jobs.flatMap(({ scenarios }) => scenarios)).toEqual(ids);
    expect(plan(["docs/workflow.md"])).toEqual([]);
    const isolated = { files: { [playtest]: 655 }, scenarios: {} };
    expect(plan(undefined, false, isolated)).toEqual([]);
    expect(plan(undefined, true, isolated).map(({ name, quarantine }) => [name, quarantine])).toEqual([
      ["quarantine-playtest-1", true], ["quarantine-playtest-2", true], ["quarantine-playtest-3", true],
    ]);
    expect(() => planServerTests(testGroups, ["scores/a"], undefined, false, empty)).toThrow(/playtest scenario IDs/);
  });

  it("balances misc files by duration without omissions", () => {
    const files = ["a", "b", "c", "d"].map((name) => `poc/${name}/${name}.servers.test.ts`);
    const table = { defaultSeconds: 60, targetSeconds: 300, files: {
      [files[0]!]: { seconds: 200 }, [files[1]!]: { seconds: 130 }, [files[2]!]: { seconds: 100 },
    } };
    const jobs = planServerTests({ ...groups, misc: files }, [], undefined, false, empty, [], table).filter(({ group }) => group === "misc");
    expect(jobs.map(({ name, files }) => [name, files])).toEqual([["misc-1", [files[0], files[3]]], ["misc-2", [files[1], files[2]]]]);
  });

  it("splits the repository's playtest and misc suites into several jobs", () => {
    const real = assign();
    const ids = loadPlaytestScenarios().map(({ id }) => id);
    const jobs = planServerTests(real, loadScenarios().map(({ id }) => id), undefined, false, empty, ids);
    const playtest = jobs.filter(({ group }) => group === "playtest");
    const misc = jobs.filter(({ group }) => group === "misc");
    expect(playtest.length).toBeGreaterThan(1);
    expect(playtest.flatMap(({ scenarios }) => scenarios)).toEqual(ids);
    expect(misc.length).toBeGreaterThan(1);
    expect(misc.flatMap(({ files }) => files).sort()).toEqual(real.misc);
  });

  it("balances durations deterministically and isolates long or explicitly solo files", () => {
    const table = { defaultSeconds: 60, targetSeconds: 180, files: {
      long: { seconds: 200 }, solo: { seconds: 30, solo: true },
      a: { seconds: 120 }, b: { seconds: 100 }, c: { seconds: 80 },
    } };
    const files = ["a", "b", "c", "new", "long", "solo"];
    expect(balanceFiles(files, table)).toEqual([["long"], ["solo"], ["a", "new"], ["b", "c"]]);
    expect(balanceFiles([...files].reverse(), table)).toEqual(balanceFiles(files, table));
    expect(balanceFiles([], table)).toEqual([]);
    expect(() => balanceFiles(files, { ...table, defaultSeconds: 0 })).toThrow(/Invalid/);
    expect(() => balanceFiles(files, { ...table, files: { a: { seconds: -1 } } })).toThrow(/Invalid/);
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
});
