import { describe, expect, it } from "vitest";
import { alreadyReported, canaryIssue, detectFailedTitle, failedStages, formatOutcomes, parseOutcomes, serversOutcome, skippedOutcomes, type AxisReport, type Outcomes } from "./version-canary-report.ts";

const passed: Outcomes = { detect: "success", api: "success", setup: "success", servers: "success", record: "skipped", ledger: "skipped" };
const axis = (version: string, outcomes: Outcomes = passed): AxisReport => ({ status: "candidate", reasons: ["moved"], version, outcomes, failures: "" });
const waiting: AxisReport = { ...axis("26.4.1", skippedOutcomes("waiting")), status: "waiting" };
const run = "https://example.invalid/runs/1";

describe("canary outcomes (#1286)", () => {
  it("treats a server job without a result as cut off", () => {
    expect(serversOutcome(["a", "b"], { a: "success", b: "success" })).toBe("success");
    expect(serversOutcome(["a", "b"], { a: "success", b: "failure" })).toBe("failure");
    expect(serversOutcome(["a", "b"], { a: "failure" })).toBe("cancelled");
    expect(serversOutcome([], {})).toBe("skipped");
  });

  it("round-trips outcomes.txt and treats missing stages as cut off", () => {
    expect(parseOutcomes(formatOutcomes(passed))).toEqual(passed);
    expect(failedStages(parseOutcomes("detect=success\napi=\n"))).toEqual(["api", "setup", "servers", "record", "ledger"]);
  });

  it("does not count skipped, waiting or unchanged stages as failures", () => {
    for (const outcomes of [passed, skippedOutcomes("waiting"), skippedOutcomes("unchanged")]) expect(failedStages(outcomes)).toEqual([]);
  });
});

describe("canary failure issue (#1286)", () => {
  const axes = { bedrock: axis("1.26.71.1"), chunker: { ...axis("1.22.1", { ...passed, servers: "cancelled" }), failures: "[mixed-1] a.servers.test.ts: works\n" }, java: waiting };

  it("is not needed when every candidate passed, even while an axis waits", () => {
    expect(canaryIssue({ ...axes, chunker: axis("1.22.1") }, run)).toBeUndefined();
  });

  it("names the candidate set and includes the outcomes, the failed tests and the run", () => {
    const issue = canaryIssue(axes, run)!;
    expect(issue.title).toBe("Version canary: 候補の検証が失敗（BDS 1.26.71.1、Chunker 1.22.1、Java 26.4.1（対応待ち））");
    expect(issue.body).toContain("| Chunker | 1.22.1 | 候補 | success | success | success | cancelled | skipped | skipped |");
    expect(issue.body).toContain("| Java | 26.4.1 | 対応待ち | success | skipped | skipped | waiting | skipped | skipped |");
    expect(issue.body).toContain("[mixed-1] a.servers.test.ts: works");
    expect(issue.body).toContain(run);
  });

  it("shortens a long list of failed tests", () => {
    const failures = Array.from({ length: 444 }, (_, i) => `test ${i}\n`).join("");
    expect(canaryIssue({ ...axes, chunker: { ...axes.chunker, failures } }, run)!.body).toContain("ほか 404 件");
  });

  it("is created once per candidate set, also after it was closed", () => {
    const { title } = canaryIssue(axes, run)!;
    expect(alreadyReported(title, [])).toBe(false);
    expect(alreadyReported(title, [{ title, state: "CLOSED" }])).toBe(true);
    const other = canaryIssue({ ...axes, bedrock: axis("1.26.71.2") }, run)!;
    expect(alreadyReported(other.title, [{ title, state: "OPEN" }])).toBe(false);
  });

  it("reports a detection failure again once the previous one was closed", () => {
    expect(canaryIssue(undefined, run)!.title).toBe(detectFailedTitle);
    expect(alreadyReported(detectFailedTitle, [{ title: detectFailedTitle, state: "OPEN" }])).toBe(true);
    expect(alreadyReported(detectFailedTitle, [{ title: detectFailedTitle, state: "CLOSED" }])).toBe(false);
  });
});
