// Read-only check that runtimeReasons still points at open issues in the matching stage (#611).
// The owner table goes stale silently when an issue closes; run this when issues close or split.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { runtimeReasons, type RuntimeReason } from "./runtime-coverage.ts";

export type OwnerIssue = {state: "OPEN" | "CLOSED"; milestone?: string};
type Reasons = Record<string, readonly [string, number, number | string]>;

/** Issue numbers the owner table refers to. */
export const ownerIssues = (reasons: Reasons = runtimeReasons): number[] =>
  [...new Set(Object.values(reasons).flatMap(([, , owner]) => typeof owner === "number" && owner ? [owner] : []))].sort((a, b) => a - b);

/** Problems in the owner table, given each referenced issue's state. Messages hold reason keys and issue numbers only. */
export function ownerProblems(issues: ReadonlyMap<number, OwnerIssue>, reasons: Reasons = runtimeReasons): string[] {
  const problems: string[] = [];
  const labels = new Set<string>();
  for (const [reason, [label, stage, owner]] of Object.entries(reasons)) {
    if (!label.trim() || labels.has(label)) problems.push(`${reason}: label is empty or duplicated`);
    labels.add(label);
    if (typeof owner === "string") {
      if (stage !== 0) problems.push(`${reason}: a non-work owner must have stage 0`);
      continue;
    }
    if (!owner) {
      if (stage !== 0) problems.push(`${reason}: stage ${stage} without an owner issue`);
      continue;
    }
    if (!Number.isSafeInteger(owner) || owner < 0) { problems.push(`${reason}: invalid owner ${owner}`); continue; }
    if (stage === 0) problems.push(`${reason}: #${owner} without a stage`);
    const issue = issues.get(owner);
    if (!issue) problems.push(`${reason}: #${owner} not found`);
    else if (issue.state !== "OPEN") problems.push(`${reason}: #${owner} is closed`);
    else if (!issue.milestone?.startsWith(`段階${stage}`)) problems.push(`${reason}: #${owner} is in ${issue.milestone ?? "no milestone"}, not 段階${stage}`);
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const issues = new Map<number, OwnerIssue>();
  for (const number of ownerIssues()) {
    try {
      const view = JSON.parse(execFileSync("gh", ["issue", "view", String(number), "--json", "state,milestone"], {encoding: "utf8"})) as
        {state: OwnerIssue["state"]; milestone: {title: string} | null};
      issues.set(number, {state: view.state, ...(view.milestone ? {milestone: view.milestone.title} : {})});
    } catch { /* reported as not found */ }
  }
  const problems = ownerProblems(issues);
  const reasons = Object.keys(runtimeReasons) as RuntimeReason[];
  console.log(`${reasons.length} reasons, ${issues.size} owner issues checked`);
  for (const problem of problems) console.log(`- ${problem}`);
  if (problems.length) process.exitCode = 1;
}
