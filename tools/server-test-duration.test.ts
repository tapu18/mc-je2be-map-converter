import { describe, expect, it, vi, afterEach } from "vitest";
import { durationReport, loadJobs } from "./server-test-duration.ts";

const job = (name: string, seconds: number) => ({ name, started_at: "2026-12-02T00:00:00Z", completed_at: new Date(Date.parse("2026-12-02T00:00:00Z") + seconds * 1000).toISOString(), html_url: "https://example.test/job" });
afterEach(() => vi.unstubAllGlobals());
describe("server job duration monitoring", () => {
  it("warns for the longest server job over 12 minutes, including non-bridge jobs", () => {
    const report = durationReport([job("servers / bridge-1", 400), job("servers / grammar", 721), job("check", 1000), job("servers / result", 1100)]);
    expect(report.warning).toContain("servers / grammar: 721s exceeds the 720s");
    expect(report.summary).toContain("Warning:");
    expect(report.summary).toContain("[servers / bridge-1]");
    expect(report.summary).not.toContain("[check]");
  });
  it("does not warn at the target, for skipped jobs, or for docs-only runs", () => {
    expect(durationReport([job("servers / bridge-1", 720)]).warning).toBeUndefined();
    expect(durationReport([{ ...job("servers / bridge-1", 900), started_at: null, completed_at: null }]).warning).toBeUndefined();
    expect(durationReport([]).warning).toBeUndefined();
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
