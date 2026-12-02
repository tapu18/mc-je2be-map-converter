// ジョブ開始から完了まで（準備・成果物の保存を含む）を監視する。
import { appendFileSync } from "node:fs";

export type TimedJob = { name: string; started_at: string | null; completed_at: string | null; html_url: string };
export const jobBudgetSeconds = 12 * 60;

export function durationReport(jobs: TimedJob[]): { summary: string; warning: string | undefined } {
  const measured = jobs.filter(job => /^servers \/ (?!result$)/.test(job.name) && job.started_at && job.completed_at)
    .map(job => ({ ...job, seconds: (Date.parse(job.completed_at!) - Date.parse(job.started_at!)) / 1000 }))
    .filter(job => Number.isFinite(job.seconds) && job.seconds >= 0)
    .sort((a, b) => b.seconds - a.seconds);
  const longest = measured[0];
  const warning = longest && longest.seconds > jobBudgetSeconds
    ? `${longest.name}: ${longest.seconds}s exceeds the ${jobBudgetSeconds}s server job target. Review tools/server-test-durations.json and sharding. ${longest.html_url}`
    : undefined;
  const summary = ["## Server job durations", "", "Target: 720s (12 minutes), including setup. Timeout remains 20 minutes.", "",
    "| Job | Seconds |", "| --- | ---: |",
    ...measured.map(job => `| [${job.name}](${job.html_url}) | ${job.seconds} |`), "",
    ...(warning ? [`Warning: ${warning}`, ""] : []),
  ].join("\n");
  return { summary, warning };
}

export async function loadJobs(api: string, repository: string, runId: string, attempt: string, token: string): Promise<TimedJob[]> {
  const jobs: TimedJob[] = [];
  for (let page = 1; ; page++) {
    const response = await fetch(`${api}/repos/${repository}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
    });
    if (!response.ok) throw new Error(`Cannot read server job durations: HTTP ${response.status}`);
    const data = await response.json() as { jobs: TimedJob[] };
    jobs.push(...data.jobs);
    if (data.jobs.length < 100) return jobs;
  }
}

if (import.meta.main) {
  const env = process.env;
  const jobs = await loadJobs(env.GITHUB_API_URL!, env.GITHUB_REPOSITORY!, env.GITHUB_RUN_ID!, env.GITHUB_RUN_ATTEMPT!, env.GITHUB_TOKEN!);
  const { summary, warning } = durationReport(jobs);
  console.log(summary);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
  if (warning) console.log(`::warning::${warning.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")}`);
}
