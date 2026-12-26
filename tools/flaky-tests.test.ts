import { describe, expect, it } from "vitest";
import { dayWindows, formatReport, isCounted, isFailedJob, mentions, parseFailedTests, parseSince } from "./flaky-tests.ts";
import type { FailedJob, FlakyRun } from "./flaky-tests.ts";

const none = { files: {}, scenarios: {} };
const run = (id: number, rest: Partial<FlakyRun> = {}): FlakyRun => ({ id, url: `https://example.test/runs/${id}`, createdAt: `2026-12-21T0${id}:00:00Z`,
  event: "pull_request", branch: `${id}-agent`, attempt: 2, conclusion: "success", ...rest });

// CI のジョブのログから切り出した行（run 50674107584、50801630925、50726172815、50653342262）
const golem = `2026-12-20T20:38:55.4909204Z \x1b[31m⎯⎯⎯⎯⎯⎯⎯\x1b[39m\x1b[1m\x1b[41m Failed Tests 1 \x1b[49m\x1b[22m\x1b[31m⎯⎯⎯⎯⎯⎯⎯\x1b[39m
2026-12-20T20:38:55.4909570Z 
2026-12-20T20:38:55.4913640Z \x1b[41m\x1b[1m FAIL \x1b[22m\x1b[49m poc/copper-golem/bedrock.servers.test.ts\x1b[2m > \x1b[22mrecords what stable scripts and commands can do with a copper golem\x1b[2m (initial run)\x1b[22m
2026-12-20T20:38:55.4917218Z \x1b[31m\x1b[1mAssertionError\x1b[22m: expected { components: [ …(10) ], …(9) } to deeply equal { components: [ …(10) ], …(9) }\x1b[39m
2026-12-20T20:38:55.4950751Z \x1b[41m\x1b[1m FAIL \x1b[22m\x1b[49m poc/copper-golem/bedrock.servers.test.ts\x1b[2m > \x1b[22mrecords what stable scripts and commands can do with a copper golem\x1b[2m (1st retry)\x1b[22m
2026-12-20T20:38:55.4951729Z \x1b[31m\x1b[1mAssertionError\x1b[22m: expected '[2026-12-20 20:33:08:934 WARN] [Scrip…' not to contain 'GOLEM_ERROR'\x1b[39m
`;
const scenario = "2026-12-21T12:50:00.0000000Z \x1b[41m\x1b[1m FAIL \x1b[22m\x1b[49m packages/bridge/src/scenario/scenarios.servers.test.ts\x1b[2m > \x1b[22mscenario datapack/decorated-pot\x1b[2m > \x1b[22mjava matches the golden data\x1b[2m (initial run, 1st retry)\x1b[22m\r\n";

describe("CI log parsing", () => {
  it("counts the first try and its retry of one test once", () => {
    expect(parseFailedTests(golem)).toEqual([{ file: "poc/copper-golem/bedrock.servers.test.ts", test: "records what stable scripts and commands can do with a copper golem" }]);
  });

  it("reads the scenario ID", () => {
    expect(parseFailedTests(scenario)).toEqual([{ file: "packages/bridge/src/scenario/scenarios.servers.test.ts",
      test: "scenario datapack/decorated-pot > java matches the golden data", scenario: "datapack/decorated-pot" }]);
  });

  it("keeps several tests of a file, parentheses in names and whole-file failures", () => {
    const log = [
      "2026-12-21T04:20:00.0000000Z  FAIL  packages/runtime-host/src/restore.servers.test.ts > keeps launches (#857) (initial run, 1st retry)",
      "2026-12-21T04:20:00.0000000Z  FAIL  packages/runtime-host/src/restore.servers.test.ts > retries only an unloaded rectangle (initial run, 1st retry)",
      "2026-12-21T04:20:00.0000000Z  FAIL  tools/agent-runner/runner.test.ts > keeps the other worker when one hits a quota (#1146)",
      "2026-12-21T04:20:00.0000000Z  FAIL  tools/broken.test.ts [ tools/broken.test.ts ]",
    ].join("\n");
    expect(parseFailedTests(log).map(({ test }) => test)).toEqual(["keeps launches (#857)", "retries only an unloaded rectangle",
      "keeps the other worker when one hits a quota (#1146)", "（ファイル全体）"]);
  });

  it("ignores logs without a Vitest failure line", () => {
    expect(parseFailedTests("2026-12-21T04:20:00.0000000Z ##[error]Process completed with exit code 1.\n2026-12-21T04:20:00.0000000Z the FAIL of x.test.ts")).toEqual([]);
  });
});

describe("selection", () => {
  it("counts failed runs and runs that passed after a rerun", () => {
    expect([run(1), run(2, { attempt: 1 }), run(3, { attempt: 1, conclusion: "failure" }), run(4, { conclusion: "cancelled" })].filter(isCounted).map(({ id }) => id)).toEqual([1, 3]);
  });

  it("leaves out the summary job and isolated jobs", () => {
    expect(["servers / mixed-1", "servers / result", "servers / quarantine-mixed-1", "全件の順番待ち", "check"].filter((name) => isFailedJob({ name, conclusion: "failure" }))).toEqual(["servers / mixed-1", "check"]);
    expect(isFailedJob({ name: "check", conclusion: "success" })).toBe(false);
  });

  it("reads --since as days or a time, three days by default", () => {
    const now = new Date("2026-12-24T00:00:00Z");
    const since = (...args: string[]) => parseSince(args, now).toISOString();
    expect(since()).toBe("2026-12-21T00:00:00.000Z");
    expect(since("--since", "7")).toBe("2026-12-17T00:00:00.000Z");
    expect(since("--since=2026-12-20T15:30Z")).toBe("2026-12-20T15:30:00.000Z");
    for (const args of [["--since"], ["--since", "x"], ["--since", "2026-12-25"], ["--until", "1"]]) expect(() => since(...args)).toThrow("--since");
  });

  it("splits the period into days", () => {
    expect(dayWindows(new Date("2026-12-22T12:00:00Z"), new Date("2026-12-24T00:00:00Z"))).toEqual([
      ["2026-12-22T12:00:00Z", "2026-12-23T12:00:00Z"], ["2026-12-23T12:00:00Z", "2026-12-24T00:00:00Z"]]);
  });
});

describe("issue titles", () => {
  it.each([
    ["CI: advancement-conditions の kill_arrow で落ちる", "packages/runtime-host/src/advancement-conditions.servers.test.ts", true],
    ["CI: damage.servers.test.ts の applyDamage", "poc/damage/damage.servers.test.ts", true],
    ["damage の設計", "poc/damage/damage.servers.test.ts", false],
    ["CI: poc/copper-golem/java.servers.test.ts が落ちる", "poc/copper-golem/java.servers.test.ts", true],
    ["CI: poc/copper-golem/java.servers.test.ts が落ちる", "poc/other/java.servers.test.ts", false],
    ["CI: poc/copper-golem/java.servers.test.ts が落ちる", "packages/runtime-host/src/copper-golem.servers.test.ts", false],
    ["CI: entity-age-extra が落ちる", "poc/entity-age/entity-age.servers.test.ts", false],
  ])("%s / %s", (title, file, expected) => expect(mentions(title, { file, test: "x" })).toBe(expected));

  it("matches a scenario by its ID, not by the shared test file", () => {
    const test = parseFailedTests(scenario)[0]!;
    expect(mentions("シナリオ decorated-pot が揺れる", test)).toBe(true);
    expect(mentions("scenarios.servers.test.ts を分ける", test)).toBe(false);
  });
});

describe("report", () => {
  const [pot] = parseFailedTests(scenario);
  const [bedrock] = parseFailedTests(golem);
  const runs = [run(1, { branch: "a" }), run(2, { branch: "a" }), run(3, { event: "push", branch: "main", conclusion: "failure", attempt: 1 }), run(4), run(5, { attempt: 1 })];
  const jobs: FailedJob[] = [
    { run: runs[3]!, job: "servers / mixed-1", tests: [bedrock!] },
    ...[2, 0, 1].map((index) => ({ run: runs[index]!, job: "servers / mixed-2", tests: [pot!] })),
    { run: runs[3]!, job: "servers / mixed-3", tests: [], note: "ログを取得できない: HTTP 404" },
  ];
  const report = (quarantine = none as Parameters<typeof formatReport>[3], titles: Parameters<typeof formatReport>[4] = []) =>
    formatReport(new Date("2026-12-20T15:30:00Z"), runs, jobs, quarantine, titles);

  it("sorts by count and shows PRs, first and last times and runs", () => {
    const rows = report().split("\n").filter((line) => /^\| (シナリオ|`)/.test(line));
    expect(rows).toEqual([
      "| シナリオ `datapack/decorated-pot`: java matches the golden data | 3 | 2 | 1 | 1 | 2026-12-21T01:00Z | 2026-12-21T03:00Z | **追跡なし** | [1](https://example.test/runs/1/attempts/1) [2](https://example.test/runs/2/attempts/1) [3](https://example.test/runs/3/attempts/1) |",
      "| `poc/copper-golem/bedrock.servers.test.ts`: records what stable scripts and commands can do with a copper golem | 1 | 1 | 1 | 0 | 2026-12-21T04:00Z | 2026-12-21T04:00Z | **追跡なし** | [4](https://example.test/runs/4/attempts/1) |",
    ]);
    expect(report()).toContain("CI 5 件のうち、再実行で通った 3 件と失敗で終わった 1 件");
    expect(report()).toContain("servers / mixed-3（ログを取得できない: HTTP 404）");
  });

  it("links the attempt that ran the tests after waiting for its turn (#1689)", () => {
    const text = formatReport(new Date("2026-12-20T15:30:00Z"), runs, [{ run: { ...runs[0]!, failedAttempt: 2 }, job: "servers / mixed-1", tests: [pot!] }], none, []);
    expect(text).toContain("[1](https://example.test/runs/1/attempts/2)");
  });

  it("marks isolated tests and open issues", () => {
    const text = report({ files: { "poc/copper-golem/bedrock.servers.test.ts": 1189 }, scenarios: { "datapack/decorated-pot": 1230 } }, [{ number: 1230, title: "decorated-pot が揺れる" }]);
    expect(text).toContain("| 隔離 #1230、Issue #1230 |");
    expect(text).toContain("| 隔離 #1189 |");
    expect(text).not.toContain("追跡なし");
  });

  it("marks an isolated playtest by its scenario ID", () => {
    const tests = parseFailedTests(" FAIL  packages/bridge/src/playtest.servers.test.ts > playtest maps > convert/remembered-facing: buttons survive conversion and pressing them matches Java");
    const text = (playtests: Record<string, number>) =>
      formatReport(new Date("2026-12-20T15:30:00Z"), runs, [{ run: runs[0]!, job: "servers / mixed-1", tests }], { files: {}, scenarios: {}, playtests }, []);
    expect(text({ "convert/remembered-facing": 1437 })).toContain("| 隔離 #1437 |");
    expect(text({ "convert/other": 1437 })).toContain("追跡なし");
  });
});
