import { expect, it } from "vitest";
import { markdown, passes } from "./handoff-worlds.ts";

type Measured = Parameters<typeof passes>[0];
const run: Measured["bedrock"] = {
  loaded: true, packStarted: true, loadCompleted: true, observationCompleted: true, ticks: 600, contentErrors: 0,
  errors: { startup: {}, load: {}, tick: {} }, failedLines: { startup: {}, load: {}, tick: {} }, tickTag: true, repeatObserved: false,
  failedLineCount: { load: 0, tick: 0 },
};
const world = (byCode: Record<string, number>): Measured => ({
  name: "demo", file: "demo.mcworld", sha256: "", bytes: 0, warnings: { bySeverity: { caution: 6 }, byCode }, rewrites: [],
  bedrock: run, bedrockPlayer: { ...run, player: { spawned: true, inventory: null, candidates: 0, clicks: [], clicksCompleted: true } },
});
const row = (w: Measured) => markdown({ commit: "0000000", dirty: false, createdAt: "", ticks: 600, clicks: 10, worlds: [{ ...w, ok: passes(w) }] })
  .split("\n").find((line) => line.startsWith("| demo.mcworld |"));

it("分類できない警告が 1 件でもあれば要確認にする (#1301)", () => {
  expect(row(world({ ENTITY_MANNEQUIN_SKIN: 6 }))).toBe("| demo.mcworld | 0.0 MB | 0 | 6 | 0 | — | 通過 |");
  expect(row(world({ ENTITY_MANNEQUIN_SKIN: 5, UNCLASSIFIED: 1 }))).toBe("| demo.mcworld | 0.0 MB | 0 | 6 | 1 | — | 要確認 |");
});

it("ほかの条件が欠けても要確認にする", () => {
  const ok = world({});
  expect(passes(ok)).toBe(true);
  expect(passes({ ...ok, bedrock: { ...run, observationCompleted: false } })).toBe(false);
  expect(passes({ ...ok, bedrock: { ...run, errors: { ...run.errors, tick: { TICK_STOPPED: 1 } } } })).toBe(false);
  expect(passes({ ...ok, bedrockPlayer: run })).toBe(false);
  expect(passes({ ...ok, rewrites: [{ id: "x", status: "unsupported" }] })).toBe(false);
});
