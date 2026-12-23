// Read-only check that runtimeReasons and the 予定 column of docs/feature-status.md still point at open issues in the
// matching stage (#611, #1175). Both go stale silently when an issue closes; run this when issues close or split.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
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

/** One issue reference in a 予定 cell, with the stage written before it (`段階1`–`段階3`, `横断`, or none). */
export type PlanReference = {row: string; stage?: string; issue: number};

/** Issue references in the 予定 column of every table in feature-status.md. A stage applies to the references after it. */
export function featureStatusPlans(markdown: string): PlanReference[] {
  const references: PlanReference[] = [];
  let column = -1;
  for (const line of markdown.split("\n")) {
    if (!line.startsWith("|")) { column = -1; continue; }
    const cells = line.slice(1, line.trimEnd().endsWith("|") ? line.trimEnd().length - 1 : undefined).split("|").map(cell => cell.trim());
    if (column < 0) { column = cells.indexOf("予定"); continue; }
    if (cells.every(cell => /^:?-+:?$/.test(cell))) continue;
    const row = cells[0] ?? "";
    let stage: string | undefined;
    for (const match of (cells[column] ?? "").matchAll(/段階([1-3])|横断|\[#(\d+)\]/g)) {
      if (match[2]) references.push({row, ...(stage ? {stage} : {}), issue: Number(match[2])});
      else stage = match[1] ? `段階${match[1]}` : "横断";
    }
  }
  return references;
}

/** Reference-style `[#n]` links used without a definition, and definitions nothing uses. */
export function featureStatusLinkProblems(markdown: string): string[] {
  const definitions = new Set<number>();
  const used = new Set<number>();
  for (const line of markdown.split("\n")) {
    const definition = /^\[#(\d+)\]:/.exec(line);
    if (definition) { definitions.add(Number(definition[1])); continue; }
    for (const match of line.matchAll(/\[#(\d+)\](?!\(|\[)/g)) used.add(Number(match[1]));
  }
  return [
    ...[...used].filter(issue => !definitions.has(issue)).sort((a, b) => a - b).map(issue => `feature-status: [#${issue}] has no link definition`),
    ...[...definitions].filter(issue => !used.has(issue)).sort((a, b) => a - b).map(issue => `feature-status: [#${issue}] is defined but unused`),
  ];
}

/** Problems in the 予定 column: references without a stage, to closed or missing issues, or to another milestone. */
export function featureStatusProblems(issues: ReadonlyMap<number, OwnerIssue>, markdown: string): string[] {
  const problems = featureStatusLinkProblems(markdown);
  for (const {row, stage, issue} of featureStatusPlans(markdown)) {
    const at = `feature-status ${row}: #${issue}`;
    const found = issues.get(issue);
    if (!stage) problems.push(`${at} without a stage`);
    if (!found) problems.push(`${at} not found`);
    else if (found.state !== "OPEN") problems.push(`${at} is closed`);
    else if (stage && !found.milestone?.startsWith(stage)) problems.push(`${at} is in ${found.milestone ?? "no milestone"}, not ${stage}`);
  }
  return problems;
}

/** Each issue's state and milestone in one GraphQL query; missing issues are left out (reported as not found). */
function fetchIssues(numbers: readonly number[]): Map<number, OwnerIssue> {
  const [owner, name] = execFileSync("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], {encoding: "utf8"}).trim().split("/");
  const fields = numbers.map(number => `i${number}: issue(number: ${number}) { state milestone { title } }`).join(" ");
  const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`;
  let output: string;
  try {
    output = execFileSync("gh", ["api", "graphql", "-f", `query=${query}`, "-F", `owner=${owner}`, "-F", `name=${name}`], {encoding: "utf8"});
  } catch (error) {
    // A missing issue fails the query but still returns the other issues.
    output = String((error as {stdout?: unknown}).stdout ?? "");
  }
  const data = (JSON.parse(output || "{}") as {data?: {repository?: Record<string, {state: OwnerIssue["state"]; milestone: {title: string} | null} | null>}})
    .data?.repository ?? {};
  const issues = new Map<number, OwnerIssue>();
  for (const number of numbers) {
    const issue = data[`i${number}`];
    if (issue) issues.set(number, {state: issue.state, ...(issue.milestone ? {milestone: issue.milestone.title} : {})});
  }
  return issues;
}

export const featureStatusPath = new URL("../docs/feature-status.md", import.meta.url);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const markdown = readFileSync(featureStatusPath, "utf8");
  const plans = featureStatusPlans(markdown);
  const issues = fetchIssues([...new Set([...ownerIssues(), ...plans.map(plan => plan.issue)])]);
  const problems = [...ownerProblems(issues), ...featureStatusProblems(issues, markdown)];
  const reasons = Object.keys(runtimeReasons) as RuntimeReason[];
  console.log(`${reasons.length} reasons and ${plans.length} feature-status plan references, ${issues.size} issues checked`);
  for (const problem of problems) console.log(`- ${problem}`);
  if (problems.length) process.exitCode = 1;
}
