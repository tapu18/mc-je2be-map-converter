// ジョブ開始から完了まで（準備・成果物の保存を含む）と、ランナー待ち、実機ジョブ全体の経過時間を監視する。
import { appendFileSync } from "node:fs";

export type TimedJob = { name: string; created_at: string; started_at: string | null; completed_at: string | null; html_url: string };
export const jobBudgetSeconds = 12 * 60;
/** 定期の全件のジョブの目安。1 ジョブの見積もりを 13 分まで使うので（server-test-plan.ts の maxTargetSeconds）、打ち切りの 20 分に近づいたら知らせる */
export const scheduledJobBudgetSeconds = 18 * 60;
/** 1 波で始まれば数秒〜数十秒。これを超えたら同時実行枠が足りていない */
export const queueBudgetSeconds = 60;
/** 最初のジョブの登録から最後の完了まで。ジョブの目安にランナー待ちの目安を足す */
export const wallClockBudgetSeconds = jobBudgetSeconds + queueBudgetSeconds;

/** limitedParallel は max-parallel で順に流す定期の全件。待ち時間と全体の経過時間は警告しない（#1343） */
export function durationReport(jobs: TimedJob[], limitedParallel = false): { summary: string; warnings: string[] } {
  const budget = limitedParallel ? scheduledJobBudgetSeconds : jobBudgetSeconds;
  const measured = jobs.filter(job => /^servers \/ (?!result$)/.test(job.name) && job.started_at && job.completed_at)
    .map(job => ({ ...job, seconds: (Date.parse(job.completed_at!) - Date.parse(job.started_at!)) / 1000,
      queued: (Date.parse(job.started_at!) - Date.parse(job.created_at)) / 1000 }))
    .filter(job => Number.isFinite(job.seconds) && job.seconds >= 0)
    .sort((a, b) => b.seconds - a.seconds);
  const longest = measured[0];
  // 失敗ジョブだけの再実行では、引き継いだジョブの created_at が再実行の時刻になり、開始より後になる。
  // 前の attempt の時間なので、待ち時間と全体の時間には入れない。
  const current = measured.filter(job => job.queued >= 0);
  const slowest = current.reduce<typeof current[number] | undefined>((max, job) => !max || job.queued > max.queued ? job : max, undefined);
  const late = current.filter(job => job.queued > queueBudgetSeconds).length;
  const wallClock = current.length
    ? (Math.max(...current.map(job => Date.parse(job.completed_at!))) - Math.min(...current.map(job => Date.parse(job.created_at)))) / 1000 : 0;
  const warnings: string[] = [];
  if (longest && longest.seconds > budget) {
    warnings.push(`${longest.name}: ${longest.seconds}s exceeds the ${budget}s server job target. Review tools/server-test-durations.json and sharding. ${longest.html_url}`);
  }
  if (slowest && late && !limitedParallel) {
    warnings.push(`${late} of ${current.length} server jobs waited over ${queueBudgetSeconds}s for a runner (longest: ${slowest.name}, ${slowest.queued}s). Check the job count and other concurrent runs. ${slowest.html_url}`);
  }
  if (wallClock > wallClockBudgetSeconds && !limitedParallel) {
    warnings.push(`Server jobs took ${wallClock}s in total, over the ${wallClockBudgetSeconds}s wall-clock target.`);
  }
  const summary = ["## Server job durations", "", `Target: ${budget}s (${budget / 60} minutes), including setup. Timeout remains 20 minutes.`, "",
    `- Jobs: ${measured.length}${measured.length > current.length ? ` (${measured.length - current.length} carried over from an earlier attempt)` : ""}`,
    `- Wall clock: ${wallClock}s (first job queued to last job completed, target ${wallClockBudgetSeconds}s)`,
    `- Longest queue: ${slowest ? `${slowest.queued}s (${slowest.name})` : "-"}, jobs over ${queueBudgetSeconds}s: ${late}`,
    `- Runner time: ${measured.reduce((sum, job) => sum + job.seconds, 0)}s`, "",
    "| Job | Seconds | Queue seconds |", "| --- | ---: | ---: |",
    ...measured.map(job => `| [${job.name}](${job.html_url}) | ${job.seconds} | ${job.queued >= 0 ? job.queued : "-"} |`), "",
    ...warnings.flatMap(warning => [`Warning: ${warning}`, ""]),
  ].join("\n");
  return { summary, warnings };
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
  const { summary, warnings } = durationReport(jobs, env.LIMITED_PARALLEL === "true");
  console.log(summary);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
  for (const warning of warnings) console.log(`::warning::${warning.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")}`);
}
