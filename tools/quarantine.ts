// 変更と関係のない PR を 2 回落とした実機テストを隔離に登録する PR を作る（#1636）。マージは管理プログラムが行う（agent-runner/quarantine.ts）。
//   npm run quarantine -- --file <テストのファイル> --issue <追跡 Issue> --run <URL> --run <URL> [--dry-run]
//   --file の代わりに --scenario <ID> か --playtest <ID>。URL は落ちたジョブか、npm run flaky が出す実行（/attempts/N）
// 手元の checkout は変更しない（commit とブランチは GitHub の API で作る）。
import { parseArgs } from "node:util";
import { loadPlaytestScenarios, loadScenarios } from "../packages/bridge/src/scenario/load.ts";
import { commitQuarantine, parseQuarantine, quarantineBranchPrefix, quarantineColumns, quarantinePath, withEntries } from "./agent-runner/quarantine.ts";
import type { QuarantineColumn, QuarantineEntry } from "./agent-runner/quarantine.ts";
import { fullQueueJob } from "./agent-runner/policy.ts";
import { command } from "./agent-runner/process.ts";
import { isFailedJob, parseFailedTests, playtestOf } from "./flaky-tests.ts";
import type { FailedTest } from "./flaky-tests.ts";
import { assign } from "./server-test-groups.ts";
import { planServerTests } from "./server-test-plan.ts";

const usage = "使い方: npm run quarantine -- (--file <パス> | --scenario <ID> | --playtest <ID>) --issue <追跡 Issue> --run <URL> --run <URL> [--dry-run]";
const minimumFailures = 2;

export type Options = { entry: QuarantineEntry; runs: string[]; dryRun: boolean };

export function parseOptions(args: string[]): Options {
  const { values } = parseArgs({ args, options: {
    file: { type: "string" }, scenario: { type: "string" }, playtest: { type: "string" },
    issue: { type: "string" }, run: { type: "string", multiple: true, default: [] }, "dry-run": { type: "boolean", default: false },
  } });
  const targets = [values.file, values.scenario, values.playtest].flatMap((key, index) => key ? [{ column: quarantineColumns[index]!, key }] : []);
  if (targets.length !== 1) throw new Error("--file・--scenario・--playtest のどれか 1 つを指定する");
  const issue = /^#?([1-9]\d*)$/.exec(values.issue ?? "")?.[1];
  if (!issue) throw new Error("--issue に追跡 Issue の番号を指定する");
  if (values.run.length < minimumFailures) throw new Error(`--run に、落ちた実行の URL を ${minimumFailures} 件以上指定する`);
  return { entry: { ...targets[0]!, issue: Number(issue) }, runs: values.run, dryRun: values["dry-run"] };
}

export type RunRef = { run: number; attempt?: number; job?: number };

/** ジョブの URL か、実行の URL（/attempts/N がなければ npm run flaky と同じ 1 回目の attempt） */
export function parseRunUrl(url: string, repo: string): RunRef {
  const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)(?:\/attempts\/(\d+))?(?:\/job\/(\d+))?\/?(?:[?#].*)?$/.exec(url);
  if (!match || match[1]!.toLowerCase() !== repo.toLowerCase()) throw new Error(`${repo} の実行かジョブの URL ではない: ${url}`);
  const run = Number(match[2]);
  return match[4] ? { run, job: Number(match[4]) } : { run, attempt: Number(match[3] ?? 1) };
}

export const matchesEntry = (test: FailedTest, { column, key }: Pick<QuarantineEntry, "column" | "key">): boolean =>
  key === { files: test.file, scenarios: test.scenario, playtests: playtestOf(test) }[column];

/** ブランチ名はテストごとに 1 つに決め、同じテストの PR を二重に作らせない */
export const branchFor = ({ column, key }: Pick<QuarantineEntry, "column" | "key">) =>
  `${quarantineBranchPrefix}${column}-${key.replace(/\.servers\.test\.ts$/, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;

/** 追跡 Issue の完了条件の末尾に、隔離の解除を足す。既にあれば undefined */
export function withReleaseCondition(body: string, key: string): string | undefined {
  const condition = `- [ ] 隔離の登録（\`${key}\`）を \`${quarantinePath}\` から外す`;
  const lines = body.replace(/\r\n/g, "\n").trimEnd().split("\n");
  if (lines.includes(condition)) return undefined;
  const heading = lines.findIndex((line) => /^#{1,6}\s+完了条件\s*$/.test(line));
  if (heading < 0) return [...lines, "", "## 完了条件", "", condition, ""].join("\n");
  const next = lines.findIndex((line, index) => index > heading && /^#{1,6}\s/.test(line));
  const section = lines.slice(heading, next < 0 ? undefined : next);
  const last = section.findLastIndex((line) => /^\s*[-*] \[[ xX]\]/.test(line));
  const insert = heading + (last < 0 ? section.findLastIndex((line) => line.trim()) : last) + 1;
  return [...lines.slice(0, insert), ...(last < 0 ? [""] : []), condition, ...lines.slice(insert), ""].join("\n");
}

export type Api = <T>(path: string, ...args: string[]) => Promise<T>;
export type Services = { repo: string; api: Api; jobLog: (id: number) => Promise<string>; gh: (...args: string[]) => Promise<string>; log: (text: string) => void };
type Failure = { url: string; tests: string[] };
type Job = { id: number; run_id: number; run_attempt: number; name: string; conclusion: string | null; html_url: string };

/** URL の実行が PR の CI で、そのログで対象のテストが落ちていることを確かめる */
async function verifyFailure({ repo, api, jobLog }: Services, entry: QuarantineEntry, url: string): Promise<Failure & { id: string }> {
  const ref = parseRunUrl(url, repo);
  const run = await api<{ event: string; path: string }>(`repos/${repo}/actions/runs/${ref.run}`);
  if (run.event !== "pull_request" || !run.path.startsWith(".github/workflows/ci.yml")) throw new Error(`PR の CI の実行ではない: ${url}`);
  const jobsOf = async (attempt: number): Promise<Job[]> => {
    const { jobs } = await api<{ jobs: Job[] }>(`repos/${repo}/actions/runs/${ref.run}/attempts/${attempt}/jobs?per_page=100`);
    // 全件の順番待ちで終わった attempt の実機テストは、次の attempt で初めて流れる（#1689）
    return jobs.some(({ name, conclusion }) => name === fullQueueJob && conclusion === "failure") ? jobsOf(attempt + 1) : jobs;
  };
  const jobs = ref.job ? [await api<Job>(`repos/${repo}/actions/jobs/${ref.job}`)] : await jobsOf(ref.attempt!);
  for (const job of jobs.filter(isFailedJob)) {
    const tests = parseFailedTests(await jobLog(job.id)).filter((test) => matchesEntry(test, entry));
    if (tests.length) return { id: `${job.run_id}/${job.run_attempt}`, url: job.html_url, tests: tests.map(({ test }) => test) };
  }
  throw new Error(`${entry.key} の失敗がログにない: ${url}`);
}

export async function quarantine({ entry, runs, dryRun }: Options, services: Services): Promise<void> {
  const { repo, api, gh, log } = services;
  const { column, key, issue } = entry;
  const branch = branchFor(entry);
  const open = JSON.parse(await gh("pr", "list", "--head", branch, "--state", "open", "--json", "url")) as { url: string }[];
  if (open.length) { log(`隔離の PR は既にある: ${open[0]!.url}`); return; }
  const base = (await api<{ object: { sha: string } }>(`repos/${repo}/git/ref/heads/main`)).object.sha;
  const file = await api<{ content: string }>(`repos/${repo}/contents/${quarantinePath}?ref=${base}`);
  const current = parseQuarantine(Buffer.from(file.content, "base64").toString("utf8"));
  if (Object.hasOwn(current[column], key)) { log(`main に登録済み（追跡 Issue #${current[column][key]}）`); return; }
  const tracking = await api<{ state: string; body: string | null; pull_request?: unknown }>(`repos/${repo}/issues/${issue}`);
  if (tracking.pull_request || tracking.state !== "open") throw new Error(`#${issue} は開いている Issue ではない`);
  const failures = new Map<string, Failure>();
  for (const url of runs) {
    const { id, ...failure } = await verifyFailure(services, entry, url);
    failures.set(id, failure);
  }
  if (failures.size < minimumFailures) throw new Error(`落ちた回数が ${failures.size} 回。同じ実行の同じ attempt は 1 回と数える（目安は ${minimumFailures} 回）`);

  const evidence = [...failures.values()].map(({ url, tests }) => `- ${url}\n${tests.map((test) => `  - ${test}`).join("\n")}`).join("\n");
  const title = `隔離: ${key}（#${issue}）`;
  const body = `Refs #${issue}（原因の調査と隔離の解除は #${issue} で行う）\n\n\`${quarantinePath}\` の \`${column}\` に \`${key}\` を登録します。\n\n` +
    `## 根拠\n\n変更と関係のない PR の CI を ${failures.size} 回落としました（\`npm run quarantine\` がログで確認）。\n\n${evidence}\n\n` +
    "マージは管理プログラムが行います（docs/agent-runner.md「隔離の PR」）。\n";
  if (dryRun) { log(`${branch}\n${title}\n\n${body}`); return; }

  const sha = await commitQuarantine(api, repo, withEntries(current, [entry]), base, [base], title);
  // 閉じた PR のブランチが残っていれば、作り直した commit に付け替える
  const refs = await api<{ ref: string }[]>(`repos/${repo}/git/matching-refs/heads/${branch}`);
  if (refs.some(({ ref }) => ref === `refs/heads/${branch}`)) await api(`repos/${repo}/git/refs/heads/${branch}`, "-X", "PATCH", "-f", `sha=${sha}`, "-F", "force=true");
  else await api(`repos/${repo}/git/refs`, "-f", `ref=refs/heads/${branch}`, "-f", `sha=${sha}`);
  const url = (await gh("pr", "create", "--base", "main", "--head", branch, "--title", title, "--body", body)).trim();
  log(`隔離の PR: ${url}`);
  const updated = withReleaseCondition(tracking.body ?? "", key);
  if (updated !== undefined) await gh("issue", "edit", String(issue), "--body", updated);
  await gh("issue", "comment", String(issue), "--body", `\`${key}\` を隔離する PR を出しました: ${url}\n\n${evidence}\n\n完了条件に、隔離の解除を足しました。`);
}

/** 今の checkout にないテストや、登録できない形の値を、PR を作る前に落とす */
function assertKnown({ column, key, issue }: QuarantineEntry): void {
  const empty: Record<QuarantineColumn, Record<string, number>> = { files: {}, scenarios: {}, playtests: {} };
  planServerTests(assign(), loadScenarios().map(({ id }) => id), undefined, true, { ...empty, [column]: { [key]: issue } }, loadPlaytestScenarios().map(({ id }) => id));
}

if (import.meta.main) {
  let options: Options;
  try {
    options = parseOptions(process.argv.slice(2));
    assertKnown(options.entry);
  } catch (error) {
    console.error(`${(error as Error).message}\n${usage}`);
    process.exit(2);
  }
  const cwd = process.cwd();
  // 接続が落ちやすい環境があるので、読み取りだけやり直す。書き込みは、届いたかわからないのでやり直さない
  const run = async (...args: string[]): Promise<string> => {
    const readOnly = args[0] === "api" ? args.length === 2 : ["view", "list"].includes(args[1]!);
    for (let retries = readOnly ? 3 : 0; ; retries--) {
      try { return await command("gh", args, { cwd }); }
      catch (error) { if (!retries || /\(HTTP 4\d\d\)/.test(String(error))) throw error; }
    }
  };
  try {
    const { nameWithOwner: repo } = JSON.parse(await run("repo", "view", "--json", "nameWithOwner")) as { nameWithOwner: string };
    await quarantine(options, {
      repo, log: console.log,
      api: async <T>(path: string, ...args: string[]) => JSON.parse(await run("api", path, ...args)) as T,
      jobLog: (id) => run("api", `repos/${repo}/actions/jobs/${id}/logs`),
      gh: (...args) => run(...args, "--repo", repo),
    });
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
