// main を取り込んだだけの PR で実機テストを省く判定と、その実行がマージ条件を通ること（#1330）
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "../packages/bridge/src/paths.ts";
import { canMerge, latestBaseRun, type Issue, type PullRequest, fullQueueJob, fullTurnContext, fullTurnText } from "./agent-runner/policy.ts";
import { checksSucceeded } from "./agent-runner/checks.ts";
import { fullVerifiedStep, mergeOnlyUpdate, pullRequestVerified, type GitRunner } from "./server-test-plan.ts";

afterEach(() => vi.unstubAllGlobals());

const H = "1".repeat(40), P1 = "2".repeat(40), P2 = "3".repeat(40), BASE = "4".repeat(40), TREE = "5".repeat(40);
const url = "https://github.com/owner/repo/actions/runs/7";

/** 既定は「取り込んだだけ」の答え。上書きで条件を 1 つずつ崩す */
function fakeGit(overrides: Partial<Record<"parents" | "ancestor" | "merge" | "tree", { status: number | null; stdout: string }>> = {}): GitRunner {
  const answers = {
    parents: { status: 0, stdout: `${H} ${P1} ${P2}\n` },
    ancestor: { status: 0, stdout: "" },
    merge: { status: 0, stdout: `${TREE}\n` },
    tree: { status: 0, stdout: `${TREE}\n` },
    ...overrides,
  };
  return (args) => {
    if (args[0] === "rev-list") return answers.parents;
    if (args[0] === "merge-base") return answers.ancestor;
    if (args[0] === "merge-tree") return answers.merge;
    if (args[0] === "rev-parse") return answers.tree;
    throw new Error(`unexpected git ${args.join(" ")}`);
  };
}

describe("mergeOnlyUpdate", () => {
  const verified = async () => url;

  it("skips server tests for a clean merge of main into a verified head and reports the parents", async () => {
    const verify = vi.fn(verified);
    expect(await mergeOnlyUpdate(H, BASE, "main", verify, fakeGit())).toEqual({ skip: true, head: H, parent: P1, main: P2, run: url });
    expect(verify).toHaveBeenCalledWith(P1);
  });

  it("does not skip when any condition fails or cannot be confirmed", async () => {
    const cases: [string, Parameters<typeof mergeOnlyUpdate>, RegExp][] = [
      ["base が main 以外", [H, BASE, "feature", verified, fakeGit()], /base が main ではない/],
      ["SHA なし", [undefined, BASE, "main", verified, fakeGit()], /SHA が不明/],
      ["通常のコミット", [H, BASE, "main", verified, fakeGit({ parents: { status: 0, stdout: `${H} ${P1}\n` } })], /マージコミットではない/],
      ["親 3 つ", [H, BASE, "main", verified, fakeGit({ parents: { status: 0, stdout: `${H} ${P1} ${P2} ${BASE}\n` } })], /マージコミットではない/],
      ["親を取得できない", [H, BASE, "main", verified, fakeGit({ parents: { status: 128, stdout: "" } })], /親を取得できない/],
      ["第 2 親が main にない", [H, BASE, "main", verified, fakeGit({ ancestor: { status: 1, stdout: "" } })], /履歴にない/],
      ["祖先を確かめられない", [H, BASE, "main", verified, fakeGit({ ancestor: { status: 128, stdout: "" } })], /確かめられない/],
      ["衝突の解消あり", [H, BASE, "main", verified, fakeGit({ merge: { status: 1, stdout: `${"6".repeat(40)}\nconflict\n` } })], /衝突/],
      ["merge-tree が使えない", [H, BASE, "main", verified, fakeGit({ merge: { status: 129, stdout: "" } })], /確かめられない/],
      ["追加の編集", [H, BASE, "main", verified, fakeGit({ tree: { status: 0, stdout: `${"6".repeat(40)}\n` } })], /ツリーが/],
      ["親の CI が成功していない", [H, BASE, "main", async () => undefined, fakeGit()], /成功していない/],
      ["親の CI が不明", [H, BASE, "main", async () => { throw new Error("HTTP 500"); }, fakeGit()], /確かめられない/],
    ];
    for (const [label, args, reason] of cases) {
      const result = await mergeOnlyUpdate(...args);
      expect(result.skip, label).toBe(false);
      expect(!result.skip && result.reason, label).toMatch(reason);
    }
  });

  // merge-tree --write-tree は git 2.38 から。CI の ubuntu-latest では必ず流れる
  const version = /(\d+)\.(\d+)/.exec(spawnSync("git", ["--version"], { encoding: "utf8" }).stdout ?? "");
  const modern = !!version && (Number(version[1]) > 2 || (Number(version[1]) === 2 && Number(version[2]) >= 38));
  it.skipIf(!modern && !process.env.CI)("judges real merges with git", async () => {
    const dir = mkdtempSync(join(tmpdir(), "merge-only-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    const runner: GitRunner = (args) => {
      const result = spawnSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      return { status: result.status, stdout: result.stdout ?? "" };
    };
    const commit = (file: string, text: string) => { writeFileSync(join(dir, file), text); git("add", "."); git("commit", "-qm", file); return git("rev-parse", "HEAD"); };
    try {
      git("init", "-q", "-b", "main");
      git("config", "user.email", "test@example.com");
      git("config", "user.name", "Test");
      commit("shared.txt", "a\n");
      git("switch", "-qc", "pr");
      const head = commit("pr.txt", "pr\n");
      git("switch", "-q", "main");
      const main = commit("main.txt", "main\n");
      const judge = async (merge: string, base = main) => mergeOnlyUpdate(merge, base, "main", async () => url, runner);
      const mergeInto = (branch: string, from: string, ...options: string[]) => {
        git("switch", "-q", "--detach", branch);
        spawnSync("git", ["merge", "-q", "--no-edit", ...options, from], { cwd: dir });
      };

      mergeInto(head, "main");
      const clean = git("rev-parse", "HEAD");
      expect(await judge(clean)).toEqual({ skip: true, head: clean, parent: head, main, run: url });
      // 通常のコミット（PR の head そのもの）
      expect((await judge(head)).skip).toBe(false);

      // 取り込んだ後に編集を足して amend したマージ
      mergeInto(head, "main");
      writeFileSync(join(dir, "pr.txt"), "edited\n");
      git("commit", "-q", "-a", "--amend", "--no-edit");
      expect(await judge(git("rev-parse", "HEAD"))).toMatchObject({ skip: false, reason: expect.stringMatching(/ツリーが/) });

      // 第 2 親が main にない（別のブランチを取り込んだ）
      git("switch", "-qc", "side", main);
      const side = commit("side.txt", "side\n");
      mergeInto(head, side);
      expect(await judge(git("rev-parse", "HEAD"))).toMatchObject({ skip: false, reason: expect.stringMatching(/履歴にない/) });

      // 衝突を解消したマージ
      git("switch", "-q", "--detach", head);
      const conflictingHead = commit("shared.txt", "pr side\n");
      git("switch", "-q", "main");
      const conflictingMain = commit("shared.txt", "main side\n");
      mergeInto(conflictingHead, "main");
      writeFileSync(join(dir, "shared.txt"), "resolved\n");
      git("commit", "-q", "-a", "--no-edit");
      expect(await judge(git("rev-parse", "HEAD"), conflictingMain)).toMatchObject({ skip: false, reason: expect.stringMatching(/衝突/) });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("pullRequestVerified", () => {
  const env = { GITHUB_API_URL: "https://api.github.com", GITHUB_REPOSITORY: "owner/repo", GITHUB_TOKEN: "token" };
  const run = (id: number, status: string, conclusion: string | null, head = P1) =>
    ({ id, head_sha: head, event: "pull_request", status, conclusion, html_url: `https://github.com/owner/repo/actions/runs/${id}` });
  const answer = (...runs: ReturnType<typeof run>[]) => ({ ok: true, json: async () => ({ workflow_runs: runs }) });

  it("accepts only a completed success as the latest pull_request run of the parent", async () => {
    const cases: [ReturnType<typeof answer>, string | undefined][] = [
      [answer(run(7, "completed", "success")), "https://github.com/owner/repo/actions/runs/7"],
      [answer(run(7, "completed", "failure")), undefined],
      [answer(run(7, "completed", "cancelled")), undefined],
      [answer(run(7, "in_progress", null)), undefined],
      [answer(), undefined],
      // 成功の後の実行（再実行や再オープン）が失敗・実行中なら検証済みとしない
      [answer(run(7, "completed", "success"), run(9, "in_progress", null)), undefined],
      [answer(run(9, "completed", "success"), run(7, "completed", "failure")), "https://github.com/owner/repo/actions/runs/9"],
      // 別の head の実行は数えない
      [answer(run(9, "completed", "success", H)), undefined],
    ];
    const fetcher = vi.fn();
    for (const [response] of cases) fetcher.mockResolvedValueOnce(response);
    vi.stubGlobal("fetch", fetcher);
    for (const [, expected] of cases) expect(await pullRequestVerified(P1, env)).toBe(expected);
    expect(fetcher.mock.calls[0]![0]).toContain(`ci.yml/runs?event=pull_request&head_sha=${P1}`);
  });

  it("requires the full-run marker of a ci:full PR and never accepts a smoke-only success (#1688)", async () => {
    const result = (conclusion: string | null, name = "servers / result") => ({ name, steps: [{ name: "Set up job", conclusion: "success" }, { name: fullVerifiedStep, conclusion }] });
    const verify = (latest: ReturnType<typeof run>, jobs: unknown[] | undefined) => {
      vi.stubGlobal("fetch", vi.fn(async (target: string) => target.includes("/actions/runs/7/jobs")
        ? { ok: !!jobs, status: 500, json: async () => ({ jobs }) } : answer(latest)));
      return pullRequestVerified(P1, env, true);
    };
    const success = run(7, "completed", "success");
    expect(await verify(success, [{ name: "check" }, result("success")])).toBe(success.html_url);
    // スモークだけの成功（印の step が skipped）、印のない古い実行、別のジョブの同名の step
    expect(await verify(success, [result("skipped")])).toBeUndefined();
    expect(await verify(success, [{ name: "servers / result", steps: [] }])).toBeUndefined();
    expect(await verify(success, [result("success", "check")])).toBeUndefined();
    // 印があっても実行全体が失敗なら認めない
    expect(await verify(run(7, "completed", "failure"), [result("success")])).toBeUndefined();
    await expect(verify(success, undefined)).rejects.toThrow(/500/);
  });

  it("throws when the API fails so that the caller selects tests as usual", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 403 }));
    await expect(pullRequestVerified(P1, env)).rejects.toThrow(/403/);
    expect(await mergeOnlyUpdate(H, BASE, "main", (parent) => pullRequestVerified(parent, env), fakeGit())).toMatchObject({ skip: false });
  });
});

describe("CI wiring for a run without server tests (#1330)", () => {
  const workflow = readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8");
  const job = (id: string) => {
    const match = new RegExp(`^  ${id}:\\n((?:    .*\\n|\\n)*)`, "m").exec(workflow);
    if (!match) throw new Error(`job ${id} not found`);
    return match[1]!;
  };
  /** step の run: | ブロックを取り出す */
  const stepScript = (name: string) => {
    const lines = workflow.split("\n");
    const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
    const run = lines.findIndex((line, index) => index > start && /^\s+run: \|$/.test(line));
    const indent = /^\s*/.exec(lines[run + 1]!)![0].length;
    const body = [];
    for (let i = run + 1; i < lines.length && (lines[i]!.trim() === "" || /^\s*/.exec(lines[i]!)![0].length >= indent); i++) body.push(lines[i]!.slice(indent));
    return body.join("\n");
  };

  it("runs check regardless of the plan and passes servers / result when no server job is selected", () => {
    expect(job("check")).not.toMatch(/^\s+(needs|if):/m);
    const script = stepScript("選択された実機テストの結果");
    const result = (env: Record<string, string>) => spawnSync("bash", ["-c", script], { env: { ...process.env, ...env } }).status;
    expect(result({ PLAN_RESULT: "success", HAS_JOBS: "false", SERVERS_RESULT: "skipped" })).toBe(0);
    expect(result({ PLAN_RESULT: "success", HAS_JOBS: "true", SERVERS_RESULT: "success" })).toBe(0);
    expect(result({ PLAN_RESULT: "failure", HAS_JOBS: "false", SERVERS_RESULT: "skipped" })).toBe(1);
    expect(result({ PLAN_RESULT: "success", HAS_JOBS: "true", SERVERS_RESULT: "skipped" })).toBe(1);
    // 全件の印は、結果の判定が成功した後に ci:full の PR だけで付ける（#1688）
    expect(job("plan")).toContain("full: ${{ steps.plan.outputs.full }}");
    const marker = job("result").indexOf(`- name: ${fullVerifiedStep}\n        if: needs.plan.outputs.full == 'true'\n`);
    expect(marker).toBeGreaterThan(job("result").indexOf("- name: 選択された実機テストの結果"));
    // 判定に必要な PR の head と base のブランチ、両親と共通祖先の履歴を渡す
    expect(job("plan")).toMatch(/HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
    expect(job("plan")).toMatch(/BASE_REF: \$\{\{ github\.event\.pull_request\.base\.ref \}\}/);
    expect(job("plan")).toMatch(/fetch-depth: 0/);
    expect(job("plan")).not.toMatch(/--depth=1/);
  });

  it("stops a full run at the queue until the runner names this run attempt, without holding check (#1689)", () => {
    expect(job("queue")).toContain(`name: ${fullQueueJob}\n`);
    expect(job("queue")).toContain("if: needs.plan.outputs.queue != ''\n");
    expect(job("servers")).toContain("needs: [plan, queue]\n");
    expect(job("servers")).toContain("(needs.queue.result == 'success' || needs.queue.result == 'skipped')");
    expect(job("result")).toContain("if: ${{ always() && needs.queue.result != 'failure' }}\n");
    const script = stepScript("順番を確かめる");
    expect(script).toContain(`.context == "${fullTurnContext}"`);
    const enter = (queue: string, turns: string, api = "true") => spawnSync("bash", ["-e", "-c", `gh() { echo "$TURNS"; ${api}; }\n${script}`],
      { env: { ...process.env, QUEUE: queue, TURNS: turns, HEAD_SHA: H, GITHUB_REPOSITORY: "owner/repo", GITHUB_RUN_ID: "10", GITHUB_RUN_ATTEMPT: "2" } }).status;
    expect(enter("wait", `run 9 attempt 1\n${fullTurnText(10, 2)}`)).toBe(0);
    expect(enter("verified", "")).toBe(0);
    // 順番がない、別の試行や別の実行の順番、確かめられないときは流さない
    for (const turns of ["", fullTurnText(10, 1), fullTurnText(10, 21), fullTurnText(110, 2)]) expect(enter("wait", turns)).toBe(1);
    expect(enter("wait", fullTurnText(10, 2), "false")).not.toBe(0);
  });

  it("lets the runner merge and wait-pr-ci accept the checks of a run that skipped server tests", () => {
    // 実機ジョブを省いた実行の checks（matrix のジョブは skipped で 1 件だけ登録される）
    const at = "2026-12-23T00:00:00Z";
    const checks = [
      { name: "check (型チェックとNodeのテスト)", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS", startedAt: at },
      { name: "実機テストの選択", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS", startedAt: at },
      { name: "servers / ${{ matrix.name }}", workflowName: "CI", status: "COMPLETED", conclusion: "SKIPPED", startedAt: at },
      { name: "servers / result", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS", startedAt: at },
    ];
    expect(checksSucceeded(checks)).toBe(true);
    const issue = { number: 1330, title: "t", body: "", state: "OPEN", labels: [], comments: [] } as unknown as Issue;
    const pr = {
      number: 1, state: "OPEN", isDraft: false, baseRefName: "main", headRefName: "1330-x", headRefOid: H, mergeStateStatus: "CLEAN",
      reviewDecision: "", labels: [], closingIssuesReferences: [{ number: 1330 }], statusCheckRollup: checks,
    } as unknown as PullRequest;
    expect(canMerge(issue, pr, "main", [{ headSha: H, event: "pull_request", status: "completed", conclusion: "success" }])).toBe(true);
    // check が落ちていればマージしない
    expect(canMerge(issue, { ...pr, statusCheckRollup: [{ ...checks[0]!, conclusion: "FAILURE" }, ...checks.slice(1)] }, "main",
      [{ headSha: H, event: "pull_request", status: "completed", conclusion: "success" }])).toBe(false);
  });
});

describe("CI on main is not cancelled while running (#1330, #1343, #1445)", () => {
  const workflow = readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8");

  it("cancels in-progress runs on other branches only and queues manual full runs behind scheduled ones", () => {
    const concurrency = /^concurrency:\n((?:  .*\n)+)/m.exec(workflow)?.[1];
    expect(concurrency).toContain("group: ci-${{ github.ref }}-${{ github.ref == 'refs/heads/main' && github.event_name == 'workflow_dispatch' && 'schedule' || github.event_name }}");
    expect(concurrency).toContain("cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}");
  });

  it("does not treat a pending push run replaced by a newer push as failed or verified", () => {
    const success = { databaseId: 1, headSha: "a", event: "push", status: "completed", conclusion: "success" };
    // 待機中に新しい push に置き換わった実行は cancelled で完了する
    const replaced = { databaseId: 2, headSha: "b", event: "push", status: "completed", conclusion: "cancelled" };
    const running = { databaseId: 3, headSha: "c", event: "push", status: "in_progress", conclusion: null };
    // 新しい push があれば飛ばし、前の完了結果で判定する（失敗扱いしない）
    expect(latestBaseRun([running, replaced, success])).toBe(success);
    expect(latestBaseRun([{ ...running, status: "completed", conclusion: "success" }, replaced, success])?.databaseId).toBe(3);
    // 置き換えた push がなければ cancelled のまま判定する（成功扱いしない）
    expect(latestBaseRun([replaced, success])).toBe(replaced);
  });
});
