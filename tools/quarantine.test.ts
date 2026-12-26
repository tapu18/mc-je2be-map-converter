import { describe, expect, it } from "vitest";
import { addedEntries, parseQuarantine } from "./agent-runner/quarantine.ts";
import { branchFor, parseOptions, parseRunUrl, quarantine, withReleaseCondition } from "./quarantine.ts";
import type { Services } from "./quarantine.ts";

const file = "poc/plate/plate.servers.test.ts";
const url = (run: number, rest = "") => `https://github.com/owner/repo/actions/runs/${run}${rest}`;
const options = (runs: string[], target = ["--file", file]) => parseOptions([...target, "--issue", "7", ...runs.flatMap((run) => ["--run", run])]);

type World = { runs: Record<number, { event?: string; log: string; queued?: boolean }>; list?: object; issue?: object; pr?: string; branch?: boolean };

/** GitHub の代わり。書き込みは writes に残す */
function fake(world: World) {
  const writes: string[][] = [];
  const logs: string[] = [];
  const respond = (path: string, args: string[]): unknown => {
    if (args.length) { writes.push([path, ...args]); return { sha: "made" }; }
    const run = Number(/\/runs\/(\d+)/.exec(path)?.[1] ?? /\/jobs\/(\d+)$/.exec(path)?.[1]);
    const job = { id: run, run_id: run, run_attempt: 1, name: "servers / mixed-1", conclusion: "failure", html_url: url(run, `/job/${run}`) };
    if (path.endsWith("/git/ref/heads/main")) return { object: { sha: "main" } };
    if (path.includes("/contents/")) return { content: Buffer.from(JSON.stringify(world.list ?? { files: {}, scenarios: {}, playtests: {} })).toString("base64") };
    if (path.includes("/issues/")) return world.issue ?? { state: "open", body: "## 完了条件\n\n- [ ] 原因がわかる\n\n## 境界\n\nなし" };
    if (path.includes("/matching-refs/")) return world.branch ? [{ ref: `refs/heads/${branchFor({ column: "files", key: file })}` }] : [];
    if (path.includes("/git/commits/")) return { tree: { sha: "tree" } };
    if (path.includes("/attempts/1/") && world.runs[run]!.queued) return { jobs: [{ ...job, id: 0, name: "全件の順番待ち" }] };
    if (path.includes("/attempts/")) return { jobs: [{ ...job, id: 0, name: "check", conclusion: "success" }, job] };
    if (path.includes("/actions/jobs/")) return job;
    if (path.includes("/actions/runs/")) return { event: world.runs[run]!.event ?? "pull_request", path: ".github/workflows/ci.yml" };
    throw new Error(`Unexpected ${path}`);
  };
  const services: Services = {
    repo: "owner/repo", log: (text) => logs.push(text),
    api: async <T>(path: string, ...args: string[]) => respond(path, args) as T,
    jobLog: async (id) => world.runs[id]!.log,
    gh: async (...args) => {
      if (args[1] === "list") return JSON.stringify(world.pr ? [{ url: world.pr }] : []);
      writes.push(args);
      return "https://github.com/owner/repo/pull/9\n";
    },
  };
  return { services, writes, logs };
}
const failed = { log: ` FAIL  ${file} > records the signal\n` };

describe("npm run quarantine", () => {
  it("opens a registration-only PR after finding the test in two failed PR runs", async () => {
    const { services, writes } = fake({ runs: { 1: failed, 2: failed } });
    await quarantine(options([url(1, "/job/1"), url(2, "/attempts/1")]), services);
    const tree = writes.find(([path]) => path!.endsWith("/git/trees"))!;
    const content = tree.find((arg) => arg.startsWith("tree[][content]="))!.slice("tree[][content]=".length);
    expect(content).toBe(JSON.stringify({ files: { [file]: 7 }, scenarios: {}, playtests: {} }, null, 2) + "\n");
    expect(writes).toContainEqual(["repos/owner/repo/git/refs", "-f", "ref=refs/heads/quarantine/files-poc-plate-plate", "-f", "sha=made"]);
    const pr = writes.find((args) => args[0] === "pr")!;
    const body = pr[pr.indexOf("--body") + 1]!;
    expect(body).toContain("Refs #7");
    expect(body).not.toMatch(/(close|fix|resolve)[sd]? #/i);
    for (const run of [1, 2]) expect(body).toContain(url(run, `/job/${run}`));
    const edit = writes.find((args) => args[0] === "issue" && args[1] === "edit")!;
    expect(edit.at(-1)).toContain("- [ ] 原因がわかる\n- [ ] 隔離の登録");
    // 追跡 Issue の状態ラベルには触れない
    expect(writes.flat().filter((arg) => arg.includes("label"))).toEqual([]);
  });

  it("reads the next attempt when the first one only waited for its turn (#1689)", async () => {
    const { services, writes } = fake({ runs: { 1: { ...failed, queued: true }, 2: failed } });
    await quarantine(options([url(1), url(2)]), services);
    expect(writes.find((args) => args[0] === "pr")!.join("\n")).toContain(url(1, "/job/1"));
  });

  it.each<[string, World, string[], RegExp]>([
    ["the same attempt twice", { runs: { 1: failed } }, [url(1, "/job/1"), url(1, "/attempts/1")], /落ちた回数が 1 回/],
    ["a run that is not a PR's", { runs: { 1: failed, 2: { ...failed, event: "schedule" } } }, [url(1), url(2)], /PR の CI の実行ではない/],
    ["a run where another test failed", { runs: { 1: failed, 2: { log: " FAIL  poc/other/a.servers.test.ts > a\n" } } }, [url(1), url(2)], /失敗がログにない/],
    ["a closed tracking issue", { runs: { 1: failed, 2: failed }, issue: { state: "closed", body: "" } }, [url(1), url(2)], /開いている Issue ではない/],
    ["a PR as the tracking issue", { runs: { 1: failed, 2: failed }, issue: { state: "open", body: "", pull_request: {} } }, [url(1), url(2)], /開いている Issue ではない/],
  ])("rejects %s and writes nothing", async (_, world, runs, message) => {
    const { services, writes } = fake(world);
    await expect(quarantine(options(runs), services)).rejects.toThrow(message);
    expect(writes).toEqual([]);
  });

  it("does nothing when the test is registered or its PR is open", async () => {
    for (const world of [{ list: { files: { [file]: 3 } } }, { pr: "https://github.com/owner/repo/pull/5" }]) {
      const { services, writes, logs } = fake({ runs: { 1: failed, 2: failed }, ...world });
      await quarantine(options([url(1), url(2)]), services);
      expect(writes).toEqual([]);
      expect(logs).toHaveLength(1);
    }
  });

  it("resets a branch left by a closed PR, and only prints in a dry run", async () => {
    const world: World = { runs: { 1: failed, 2: failed }, branch: true };
    const real = fake(world);
    await quarantine(options([url(1), url(2)]), real.services);
    expect(real.writes).toContainEqual(["repos/owner/repo/git/refs/heads/quarantine/files-poc-plate-plate", "-X", "PATCH", "-f", "sha=made", "-F", "force=true"]);
    const dry = fake(world);
    await quarantine({ ...options([url(1), url(2)]), dryRun: true }, dry.services);
    expect(dry.writes).toEqual([]);
  });

  it("matches scenario and playtest failures by ID", async () => {
    const suite = "packages/bridge/src";
    for (const [target, line] of [
      [["--scenario", "datapack/pot"], ` FAIL  ${suite}/scenario/scenarios.servers.test.ts > scenario datapack/pot > java matches the golden data`],
      [["--playtest", "convert/face"], ` FAIL  ${suite}/playtest.servers.test.ts > playtest maps > convert/face: buttons survive`],
    ] as const) {
      const { services, writes } = fake({ runs: { 1: { log: line }, 2: { log: line } } });
      await quarantine(options([url(1), url(2)], [...target]), services);
      expect(writes.some((args) => args[0] === "pr")).toBe(true);
    }
  });
});

it("parses options and run URLs", () => {
  expect(() => parseOptions(["--file", file, "--scenario", "a", "--issue", "7", "--run", "a", "--run", "b"])).toThrow("どれか 1 つ");
  expect(() => parseOptions(["--file", file, "--issue", "x", "--run", "a", "--run", "b"])).toThrow("--issue");
  expect(() => options([url(1)])).toThrow("2 件以上");
  expect(parseRunUrl(url(5, "/job/6"), "owner/repo")).toEqual({ run: 5, job: 6 });
  expect(parseRunUrl(url(5, "/attempts/2"), "owner/repo")).toEqual({ run: 5, attempt: 2 });
  expect(parseRunUrl(url(5), "owner/repo")).toEqual({ run: 5, attempt: 1 });
  expect(() => parseRunUrl(url(5), "owner/other")).toThrow("owner/other");
});

it("adds the release condition once, wherever the issue keeps its conditions", () => {
  const added = withReleaseCondition("### 完了条件\n- [ ] a\n\n## 境界\n- b", "x")!;
  expect(added).toMatch(/- \[ \] a\n- \[ \] 隔離の登録（`x`）.*\n\n## 境界\n- b\n$/);
  expect(withReleaseCondition(added, "x")).toBeUndefined();
  expect(withReleaseCondition("本文だけ", "x")).toMatch(/^本文だけ\n\n## 完了条件\n\n- \[ \] 隔離/);
});

it("recognises pure additions only", () => {
  const list = (files: Record<string, number>) => parseQuarantine(JSON.stringify({ files }));
  expect(addedEntries(list({ a: 1 }), list({ a: 1, b: 2 }))).toEqual([{ column: "files", key: "b", issue: 2 }]);
  for (const after of [{ a: 1 }, { b: 2 }, { a: 2, b: 2 }, { a: 1, b: 0 }]) expect(addedEntries(list({ a: 1 }), list(after))).toBeUndefined();
  expect(() => parseQuarantine('{"other":{}}')).toThrow("other");
});
