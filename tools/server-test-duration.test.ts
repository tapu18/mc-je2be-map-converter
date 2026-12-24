import { describe, expect, it, vi, afterEach } from "vitest";
import { durationReport, loadJobs } from "./server-test-duration.ts";

const at = (seconds: number) => new Date(Date.parse("2026-12-02T00:00:00Z") + seconds * 1000).toISOString();
const job = (name: string, seconds: number, queued = 0) => ({
  name, created_at: at(0), started_at: at(queued), completed_at: at(queued + seconds), html_url: "https://example.test/job",
});
afterEach(() => vi.unstubAllGlobals());
describe("server job duration monitoring", () => {
  it("warns for the longest server job over 12 minutes, including non-bridge jobs", () => {
    const report = durationReport([job("servers / bridge-1", 400), job("servers / grammar", 721), job("check", 1000), job("servers / result", 1100)]);
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings[0]).toContain("servers / grammar: 721s exceeds the 720s");
    expect(report.summary).toContain("Warning:");
    expect(report.summary).toContain("[servers / bridge-1]");
    expect(report.summary).not.toContain("[check]");
  });
  it("does not warn at the target, for skipped jobs, or for docs-only runs", () => {
    expect(durationReport([job("servers / bridge-1", 720, 60)]).warnings).toEqual([]);
    expect(durationReport([{ ...job("servers / bridge-1", 900), started_at: null, completed_at: null }]).warnings).toEqual([]);
    expect(durationReport([]).warnings).toEqual([]);
  });
  it("allows the queue and longer jobs of a periodic run limited by max-parallel (#1343)", () => {
    expect(durationReport([job("servers / mixed-1", 900), job("servers / mixed-13", 900, 900)], true).warnings).toEqual([]);
    expect(durationReport([job("servers / mixed-1", 1090)], true).warnings).toEqual([expect.stringContaining("1090s exceeds the 1080s")]);
  });
  it("reports queue time and wall clock, and warns when jobs wait for a second wave", () => {
    const report = durationReport([job("servers / bridge-1", 452, 6), job("servers / bridge-6", 520, 279), job("check", 100, 900)]);
    expect(report.summary).toContain("Wall clock: 799s");
    expect(report.summary).toContain("Longest queue: 279s (servers / bridge-6), jobs over 60s: 1");
    expect(report.summary).toContain("Runner time: 972s");
    expect(report.summary).toContain("| 520 | 279 |");
    expect(report.warnings).toEqual([
      expect.stringContaining("1 of 2 server jobs waited over 60s"), expect.stringContaining("799s in total, over the 780s"),
    ]);
  });
  it("excludes jobs carried over by a partial re-run from queue time and wall clock", () => {
    // 再実行で引き継いだジョブは、created_at だけが再実行の時刻になる
    const carried = { ...job("servers / bridge-1", 400), created_at: at(2000) };
    const rerun = { ...job("servers / bridge-2", 300), created_at: at(2000), started_at: at(2005), completed_at: at(2305) };
    const report = durationReport([carried, rerun]);
    expect(report.warnings).toEqual([]);
    expect(report.summary).toContain("Wall clock: 305s");
    expect(report.summary).toContain("Longest queue: 5s (servers / bridge-2)");
    expect(report.summary).toContain("1 carried over");
    expect(report.summary).toContain("| 400 | - |");
  });
  it("paginates within the current attempt and reports API failures", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ jobs: Array.from({ length: 100 }, () => job("servers / bridge-1", 800)) }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ jobs: [job("servers / bridge-2", 400)] }) });
    vi.stubGlobal("fetch", fetcher);
    expect(await loadJobs("https://api.github.com", "owner/repo", "123", "2", "token")).toHaveLength(101);
    expect(fetcher.mock.calls[1]![0]).toContain("/runs/123/attempts/2/jobs?per_page=100&page=2");
    fetcher.mockResolvedValueOnce({ ok: false, status: 403 });
    await expect(loadJobs("https://api.github.com", "owner/repo", "123", "2", "token")).rejects.toThrow("HTTP 403");
  });
});
