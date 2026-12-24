// Version canary の結果を軸ごとにまとめ、定期実行の失敗を Issue にする（#1286）。
//   node tools/version-canary-report.ts collect <軸>   軸の各ジョブの成果物から outcomes.txt と failures.txt を作る
//   node tools/version-canary-report.ts report         全部の軸をまとめる。失敗があれば issue.md と題を作り、REPORT_ISSUE=true なら Issue を作る
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseFailedTests } from "./flaky-tests.ts";
import { AXES, isAxis, type Axis, type AxisStatus, type Detected } from "./version-canary-select.ts";

export const STAGES = ["detect", "api", "setup", "servers", "record", "ledger"] as const;
/** 値は GitHub Actions の結果（success・failure・cancelled・skipped）か、動かさない軸の unchanged・waiting */
export type Outcomes = Record<typeof STAGES[number], string>;

export const formatOutcomes = (outcomes: Outcomes) => STAGES.map((stage) => `${stage}=${outcomes[stage]}\n`).join("");
export function parseOutcomes(text: string): Outcomes {
  const entries = Object.fromEntries(text.split("\n").filter(Boolean).map((line) => line.split("=", 2)));
  return Object.fromEntries(STAGES.map((stage) => [stage, entries[stage] || "cancelled"])) as Outcomes;
}

/** 動かさない軸の結果。検出だけが済んでいる */
export const skippedOutcomes = (status: Exclude<AxisStatus, "candidate">): Outcomes =>
  ({ detect: "success", api: "skipped", setup: "skipped", servers: status, record: "skipped", ledger: "skipped" });

/** 分割した実機ジョブの結果をまとめる。結果を残さなかったジョブは、時間の上限か取り消しで打ち切られたとみなす */
export function serversOutcome(planned: readonly string[], results: Readonly<Record<string, string>>): string {
  if (!planned.length) return "skipped";
  const outcomes = planned.map((name) => results[name] || "cancelled");
  return ["cancelled", "failure"].find((bad) => outcomes.includes(bad)) ?? (outcomes.every((x) => x === "success") ? "success" : "failure");
}

export const failedStages = (outcomes: Outcomes) => STAGES.filter((stage) => ["failure", "cancelled"].includes(outcomes[stage]));

export type AxisReport = { status: AxisStatus; reasons: readonly string[]; version: string; outcomes: Outcomes; failures: string };
export type CanaryIssue = { title: string; body: string };
const NAMES: Record<Axis, string> = { bedrock: "BDS", chunker: "Chunker", java: "Java" };
const LABELS: Record<AxisStatus, string> = { candidate: "候補", unchanged: "固定版のまま", waiting: "対応待ち" };
export const detectFailedTitle = "Version canary: 候補の検出に失敗";
const maxFailureLines = 40;

/** 失敗があれば Issue の題と本文を返す。axes が undefined なら検出の失敗。題は候補の組ごとに決まる */
export function canaryIssue(axes: Record<Axis, AxisReport> | undefined, run: string): CanaryIssue | undefined {
  const next = "原因ごとに既存の Issue を探し（docs/workflow.md「別の作業を起票する」）、あればコメントし、なければ起票する。結果の読み方は docs/workflow.md「サーバー・API の版上げ」。";
  if (!axes) return { title: detectFailedTitle, body: `Version canary が候補の版を検出できなかった。検出のステップのログを見る。\n\n実行: ${run}\n` };
  const failed = AXES.filter((axis) => failedStages(axes[axis].outcomes).length);
  if (!failed.length) return undefined;
  const versions = AXES.map((axis) => `${NAMES[axis]} ${axes[axis].version}${axes[axis].status === "candidate" ? "" : `（${LABELS[axes[axis].status]}）`}`).join("、");
  const lines = ["Version canary の定期実行が失敗したか、打ち切られた。軸ごとに 1 つの版だけを候補にし、ほかは固定版で動かしている（#1286）。", "", `実行: ${run}（artifact \`version-canary\`）`, "",
    `| 軸 | 版 | 扱い | ${STAGES.join(" | ")} |`, `| --- | --- | --- |${" --- |".repeat(STAGES.length)}`,
    ...AXES.map((axis) => { const x = axes[axis]; return `| ${NAMES[axis]} | ${x.version} | ${LABELS[x.status]} | ${STAGES.map((stage) => x.outcomes[stage]).join(" | ")} |`; })];
  for (const axis of AXES) {
    const { reasons, failures } = axes[axis];
    const tests = failures.split("\n").filter(Boolean);
    if (!reasons.length && !tests.length) continue;
    lines.push("", `## ${NAMES[axis]}`, "", ...reasons.map((reason) => `- ${reason}`));
    if (tests.length) lines.push("", "落ちたテスト：", "", "```text", ...tests.slice(0, maxFailureLines), ...(tests.length > maxFailureLines ? [`ほか ${tests.length - maxFailureLines} 件（failures.txt）`] : []), "```");
  }
  lines.push("", "## 作業", "", next, "", "## 完了条件", "", "- [ ] 失敗した軸のそれぞれの原因が、Issue かコメントで追跡されている");
  return { title: `Version canary: 候補の検証が失敗（${versions}）`, body: lines.join("\n") + "\n" };
}

/** 同じ候補の組では、閉じた Issue があっても作り直さない。検出の失敗は候補がわからないので、開いている Issue だけを見る */
export const alreadyReported = (title: string, issues: readonly { title: string; state: string }[]) =>
  issues.some((issue) => issue.title === title && (title !== detectFailedTitle || issue.state === "OPEN"));

const out = "servers/version-canary";
const read = (path: string) => existsSync(path) ? readFileSync(path, "utf8") : "";
const output = (name: string, value: string) => { if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`); };
const summary = (text: string) => { console.log(text); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`); };

/** 成果物はジョブごとのディレクトリに展開されている */
function collect(axis: Axis): void {
  const parts = `${out}/parts`;
  const files = existsSync(parts) ? readdirSync(parts, { recursive: true, encoding: "utf8" }).sort() : [];
  const named = (name: string) => files.filter((path) => basename(path) === name).map((path) => join(parts, path));
  const planned = JSON.parse(process.env.JOBS || "[]") as string[];
  const results = Object.fromEntries(planned.flatMap((name) => named(`${name}.outcome`)).map((path) => read(path).trim().split("=", 2)));
  const env = (name: string) => process.env[name] || "cancelled";
  const outcomes: Outcomes = {
    detect: "success", api: env("API"), setup: env("SETUP"), servers: serversOutcome(process.env.SETUP === "success" ? planned : [], results),
    record: env("RECORD"), ledger: env("LEDGER"),
  };
  const failures = [
    ...named("api-check.log").flatMap((path) => parseFailedTests(read(path)).map((x) => ({ stage: "api", ...x }))),
    ...planned.flatMap((name) => named(`${name}.log`).flatMap((path) => parseFailedTests(read(path)).map((x) => ({ stage: name, ...x })))),
  ].map(({ stage, file, test }) => `[${stage}] ${file}: ${test}`);
  const directory = `${out}/axes/${axis}`;
  mkdirSync(directory, { recursive: true });
  for (const path of named("versions.json").slice(0, 1)) cpSync(path, `${directory}/versions.json`);
  writeFileSync(`${directory}/outcomes.txt`, formatOutcomes(outcomes));
  writeFileSync(`${directory}/servers.txt`, planned.map((name) => `${name}=${results[name] || (process.env.SETUP === "success" ? "cancelled" : "skipped")}\n`).join(""));
  writeFileSync(`${directory}/failures.txt`, failures.map((line) => `${line}\n`).join(""));
  summary(`## ${NAMES[axis]}\n\n\`\`\`text\n${formatOutcomes(outcomes)}\`\`\`\n\n落ちたテスト ${failures.length} 件（failures.txt）`);
  output("failed", String(failedStages(outcomes).length > 0));
}

function report(): void {
  mkdirSync(out, { recursive: true });
  const detected = existsSync(`${out}/detected.json`) ? JSON.parse(read(`${out}/detected.json`)) as Detected : undefined;
  const axes = detected && Object.fromEntries(AXES.map((axis) => {
    const directory = `${out}/axes/${axis}`;
    return [axis, { ...detected.axes[axis], version: detected.candidate[axis].version, failures: read(`${directory}/failures.txt`),
      outcomes: parseOutcomes(read(`${directory}/outcomes.txt`) || "detect=success") }];
  })) as Record<Axis, AxisReport> | undefined;
  const url = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`;
  const issue = canaryIssue(axes, url);
  if (!issue) return summary("失敗した軸はない。");
  summary(`# ${issue.title}\n\n${issue.body}`);
  writeFileSync(`${out}/issue.md`, issue.body);
  if (process.env.REPORT_ISSUE !== "true") return;
  const gh = (...args: string[]) => execFileSync("gh", args, { encoding: "utf8" });
  const issues = JSON.parse(gh("issue", "list", "--state", "all", "--search", "\"Version canary\" in:title", "--limit", "500", "--json", "title,state")) as { title: string; state: string }[];
  if (alreadyReported(issue.title, issues)) return summary("同じ候補の組の Issue があるため、作り直さない。");
  summary(gh("issue", "create", "--title", issue.title, "--body-file", `${out}/issue.md`, "--label", "type:infra", "--milestone", "横断: テスト・構成・配布"));
}

if (import.meta.main) {
  const [mode, axis] = process.argv.slice(2);
  if (mode === "collect" && isAxis(axis)) collect(axis);
  else if (mode === "report") report();
  else throw new Error("Usage: node tools/version-canary-report.ts collect <axis> | report");
}
