// 再実行で通った、または失敗で終わった CI から、1 回目の attempt で落ちたテストごとの件数を表にする（読み取り専用、#1279）。
//   npm run flaky                                （直近 3 日）
//   npm run flaky -- --since 2026-12-20T15:30Z   （日時。--since 7 のように日数でもよい）
// GitHub は変更しない（隔離の登録や Issue の起票はしない）。認証には gh を使う。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fullQueueJob, isQuarantineJob } from "./agent-runner/policy.ts";

const DAY = 24 * 60 * 60 * 1000;
export const defaultSinceDays = 3;

export type FailedTest = { file: string; test: string; scenario?: string };
export type FlakyRun = { id: number; url: string; createdAt: string; event: string; branch: string; attempt: number; conclusion: string;
  /** 落ちた attempt。順番待ち（#1689）で終わった attempt の次なら 2 以上。なければ 1 */
  failedAttempt?: number };
/** 1 回目の attempt（順番待ちなら次の attempt も）で落ちたジョブ。tests が空なら、理由を note に書く */
export type FailedJob = { run: FlakyRun; job: string; tests: FailedTest[]; note?: string };
export type Quarantine = { files: Record<string, number>; scenarios: Record<string, number>; playtests?: Record<string, number> };
export type OpenIssue = { number: number; title: string };

/** --since の値（日数か日時）を日時にする */
export function parseSince(args: string[], now = new Date()): Date {
  if (!args.length) return new Date(now.getTime() - defaultSinceDays * DAY);
  const value = args.length === 1 ? /^--since=(.+)$/.exec(args[0]!)?.[1] : args.length === 2 && args[0] === "--since" ? args[1] : undefined;
  if (!value) throw new Error("--since のほかの引数は使えない");
  const since = /^\d+(\.\d+)?$/.test(value) ? now.getTime() - Number(value) * DAY : /^\d{4}-\d{2}-\d{2}/.test(value) ? Date.parse(value) : NaN;
  if (!Number.isFinite(since) || since >= now.getTime()) throw new Error(`--since が過去の日時でも日数でもない: ${value}`);
  return new Date(since);
}

/** 実行の一覧は 1 回の検索で 1,000 件までしか取れないので、1 日ごとに分ける */
export function dayWindows(since: Date, now: Date): [string, string][] {
  const iso = (time: number) => new Date(time).toISOString().replace(/\.\d+Z$/, "Z");
  const windows: [string, string][] = [];
  for (let start = since.getTime(); start < now.getTime(); start += DAY) windows.push([iso(start), iso(Math.min(start + DAY, now.getTime()))]);
  return windows;
}

/** 数える実行：失敗で終わったものと、再実行で通ったもの。取り消しは数えない */
export const isCounted = (run: FlakyRun) => run.conclusion === "failure" || (run.conclusion === "success" && run.attempt >= 2);

/** ログを読むジョブ。結果をまとめるだけの servers / result、実行の成否に入らない隔離ジョブ、全件の順番待ち（#1689）は除く */
export const isFailedJob = (job: { name: string; conclusion: string | null }) =>
  ["failure", "timed_out", "cancelled"].includes(job.conclusion ?? "") && job.name !== "servers / result" && job.name !== fullQueueJob && !isQuarantineJob(job.name);

/** ジョブのログの Vitest の FAIL 行から、落ちたテストを重複なく取り出す（初回と再試行で 1 件） */
export function parseFailedTests(log: string): FailedTest[] {
  const found = new Map<string, FailedTest>();
  for (const line of log.replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/)) {
    const match = /^(?:\S+Z )?\s*FAIL\s+(\S+\.test\.ts)(?: > (.+?)| \[ .+ \])?\s*$/.exec(line);
    if (!match) continue;
    const file = match[1]!;
    const test = (match[2] ?? "（ファイル全体）").replace(/ \((?:(?:initial run|\d+(?:st|nd|rd|th) retry)(?:, )?)+\)$/, "");
    const scenario = /^scenario (\S+) > /.exec(test)?.[1];
    found.set(`${file}\n${test}`, { file, test, ...(scenario ? { scenario } : {}) });
  }
  return [...found.values()];
}

/**
 * 題がテストのファイル名（かシナリオ ID）を含むか。題では .servers.test.ts を略すことが多いので、
 * ハイフンを含む名前は拡張子なしでも一致とする。java や bedrock のような一般的な名前は、拡張子かパスを要る。
 */
export function mentions(title: string, { file, scenario }: FailedTest): boolean {
  const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  const stem = (path: string) => path.replace(/(\.servers|\.data)?\.test\.ts$/, "");
  const target = scenario ?? stem(file);
  const names = scenario ? [scenario] : [file, target, base(file)];
  if (base(target).includes("-")) names.push(base(target));
  return names.some((name) => new RegExp(`(?<![\\w./-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w/-]|\\.\\w)`).test(title));
}

/** プレイテストの失敗なら、そのシナリオ ID */
export const playtestOf = (test: FailedTest) => test.file.endsWith("/playtest.servers.test.ts") ? /^playtest maps > (\S+): /.exec(test.test)?.[1] : undefined;

function tracking(test: FailedTest, quarantine: Quarantine, issues: OpenIssue[]): string {
  const playtest = playtestOf(test);
  const isolated = (test.scenario ? quarantine.scenarios[test.scenario] : undefined)
    ?? (playtest ? quarantine.playtests?.[playtest] : undefined) ?? quarantine.files[test.file];
  const open = issues.filter(({ title }) => mentions(title, test)).map(({ number }) => `#${number}`);
  return [...(isolated ? [`隔離 #${isolated}`] : []), ...(open.length ? [`Issue ${open.join(" ")}`] : [])].join("、") || "**追跡なし**";
}

const cell = (text: string) => text.replaceAll("|", "\\|");
const minute = (time: string) => time.slice(0, 16) + "Z";
const link = (run: FlakyRun) => `[${run.id}](${run.url}/attempts/${run.failedAttempt ?? 1})`;

export function formatReport(since: Date, runs: FlakyRun[], jobs: FailedJob[], quarantine: Quarantine, issues: OpenIssue[]): string {
  const rows = new Map<string, { test: FailedTest; runs: FlakyRun[] }>();
  for (const job of jobs) for (const test of job.tests) {
    const key = `${test.file}\n${test.test}`;
    const row = rows.get(key) ?? { test, runs: [] };
    row.runs.push(job.run);
    rows.set(key, row);
  }
  const counted = runs.filter(isCounted);
  const passed = (list: FlakyRun[]) => list.filter(({ conclusion }) => conclusion === "success").length;
  const lines = [`${minute(since.toISOString())} 以降に完了した CI ${runs.length} 件のうち、再実行で通った ${passed(counted)} 件と失敗で終わった ${counted.length - passed(counted)} 件の、1 回目の attempt を数えた。`, ""];
  if (rows.size) {
    lines.push("| テスト | 落ちたジョブ | うち再実行で通過 | PR の数 | PR 以外 | 最初 | 最後 | 追跡 | 実行 |", "| --- | ---: | ---: | ---: | ---: | --- | --- | --- | --- |");
    const sorted = [...rows.values()].sort((a, b) => b.runs.length - a.runs.length || passed(b.runs) - passed(a.runs) || a.test.file.localeCompare(b.test.file));
    for (const { test, runs: hit } of sorted) {
      hit.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const prs = hit.filter(({ event }) => event === "pull_request");
      const name = test.scenario ? `シナリオ \`${test.scenario}\`: ${test.test.replace(/^scenario \S+ > /, "")}` : `\`${test.file}\`: ${test.test}`;
      // PR ごとにブランチを分ける運用なので、ブランチの数を PR の数とする（完了した PR の番号は実行の API に残らない）
      lines.push(`| ${[cell(name), hit.length, passed(hit), new Set(prs.map(({ branch }) => branch)).size, hit.length - prs.length,
        minute(hit[0]!.createdAt), minute(hit.at(-1)!.createdAt), tracking(test, quarantine, issues), hit.map(link).join(" ")].join(" | ")} |`);
    }
  } else lines.push("落ちたテストはない。");
  const unknown = jobs.filter(({ tests }) => !tests.length);
  if (unknown.length) lines.push("", "落ちたテストを特定できなかったジョブ：", "",
    ...unknown.map(({ run, job, note }) => `- ${link(run)} ${job}（${note ?? "ログに Vitest の FAIL 行がない"}）`));
  return lines.join("\n") + "\n";
}

class HttpError extends Error {}

/**
 * GitHub の API を読む。1 件ごとに gh を起動すると毎回つなぎ直しになり、接続が落ちやすい環境で数分かかったため、
 * 認証だけ gh から受け取り、fetch の接続を使い回す。読み取りだけなので、通信の失敗と 5xx はやり直す。
 */
function createApi(repository: string, token: string): (path: string) => Promise<string> {
  return async (path) => {
    for (let retries = 5; ; retries--) {
      try {
        const response = await fetch(`https://api.github.com/repos/${repository}/${path}`, {
          headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(10_000),
        });
        if (response.ok) return await response.text();
        if (response.status < 500 || !retries) throw new HttpError(`HTTP ${response.status}`);
      } catch (error) {
        if (!retries || error instanceof HttpError) throw error;
      }
    }
  };
}
type Api = ReturnType<typeof createApi>;

/** 同時に limit 件まで動かし、入力の順に結果を返す */
async function mapLimit<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await run(items[index]!);
    }
  }));
  return out;
}

type ApiRun = { id: number; html_url: string; created_at: string; event: string; head_branch: string; run_attempt: number; conclusion: string };

async function loadRuns(api: Api, since: Date, now: Date): Promise<FlakyRun[]> {
  const pages = await mapLimit(dayWindows(since, now), 8, async ([from, to]) => {
    const found: ApiRun[] = [];
    for (let page = 1; ; page++) {
      const data = JSON.parse(await api(`actions/workflows/ci.yml/runs?status=completed&created=${from}..${to}&per_page=100&page=${page}`)) as { total_count: number; workflow_runs: ApiRun[] };
      if (data.total_count > 1000) throw new Error(`${from} からの 1 日の実行が 1,000 件を超え、全部は取れない`);
      found.push(...data.workflow_runs);
      if (data.workflow_runs.length < 100) return found;
    }
  });
  const runs = new Map(pages.flat().map((run) => [run.id, { id: run.id, url: run.html_url, createdAt: run.created_at, event: run.event,
    branch: run.head_branch, attempt: run.run_attempt, conclusion: run.conclusion } satisfies FlakyRun]));
  return [...runs.values()];
}

async function loadOpenIssues(api: Api): Promise<OpenIssue[]> {
  const found: OpenIssue[] = [];
  for (let page = 1; ; page++) {
    const data = JSON.parse(await api(`issues?state=open&per_page=100&page=${page}`)) as (OpenIssue & { pull_request?: unknown })[];
    found.push(...data.filter((issue) => !issue.pull_request));
    if (data.length < 100) return found;
  }
}

const reason = (error: unknown) => error instanceof HttpError ? error.message : "通信の失敗";

async function loadFailedJobs(api: Api, runs: FlakyRun[]): Promise<FailedJob[]> {
  const jobs = await mapLimit(runs, 8, async (run): Promise<{ run: FlakyRun; job: string; id?: number; note?: string }[]> => {
    try {
      const failed: { run: FlakyRun; job: string; id: number }[] = [];
      for (let attempt = 1; ; attempt++) {
        const data = JSON.parse(await api(`actions/runs/${run.id}/attempts/${attempt}/jobs?per_page=100`)) as
          { jobs: { id: number; name: string; conclusion: string | null }[] };
        failed.push(...data.jobs.filter(isFailedJob).map(({ id, name }) => ({ run: { ...run, failedAttempt: attempt }, job: name, id })));
        // 全件の順番待ちで終わった attempt の実機テストは、次の attempt で初めて流れる（#1689）
        if (!data.jobs.some(({ name, conclusion }) => name === fullQueueJob && conclusion === "failure")) break;
        if (attempt >= run.attempt) return failed;
      }
      return failed.length ? failed : [{ run, job: "（なし）", note: "1 回目の attempt に、数える対象の失敗ジョブがない" }];
    } catch (error) {
      return [{ run, job: "（ジョブの一覧）", note: `取得できない: ${reason(error)}` }];
    }
  });
  // 失敗したジョブのログだけを 1 回ずつ取る。実行全体のログは成功したジョブの分も含み大きい
  return mapLimit(jobs.flat(), 8, async ({ run, job, id, note }): Promise<FailedJob> => {
    if (id === undefined) return { run, job, tests: [], ...(note ? { note } : {}) };
    try {
      return { run, job, tests: parseFailedTests(await api(`actions/jobs/${id}/logs`)) };
    } catch (error) {
      return { run, job, tests: [], note: `ログを取得できない: ${reason(error)}` };
    }
  });
}

if (import.meta.main) {
  const now = new Date();
  let since: Date;
  try {
    since = parseSince(process.argv.slice(2), now);
  } catch (error) {
    console.error(`${(error as Error).message}\n使い方: npm run flaky -- [--since <日時または日数>]（既定は ${defaultSinceDays} 日）`);
    process.exit(2);
  }
  const quarantine = JSON.parse(readFileSync(new URL("./server-test-quarantine.json", import.meta.url), "utf8")) as Quarantine;
  const run = (file: string, ...args: string[]) => execFileSync(file, args, { encoding: "utf8" }).trim();
  const repository = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(run("git", "remote", "get-url", "origin"))?.[1];
  if (!repository) throw new Error("origin が GitHub のリポジトリではない");
  const api = createApi(repository, run("gh", "auth", "token"));
  const [runs, issues] = await Promise.all([loadRuns(api, since, now), loadOpenIssues(api)]);
  process.stdout.write(formatReport(since, runs, await loadFailedJobs(api, runs.filter(isCounted)), quarantine, issues));
}
