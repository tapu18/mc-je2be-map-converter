import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import type { PlayerAction } from "../packages/bridge/src/probe-contract.ts";
import { describeAction, parseActions, readActions } from "./handoff-actions.ts";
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
  expect(row(world({ ENTITY_MANNEQUIN_SKIN: 6 }))).toBe("| demo.mcworld | 0.0 MB | 0 | 6 | 0 | — | 操作は未確認 | 通過 |");
  expect(row(world({ ENTITY_MANNEQUIN_SKIN: 5, UNCLASSIFIED: 1 }))).toBe("| demo.mcworld | 0.0 MB | 0 | 6 | 1 | — | 操作は未確認 | 要確認 |");
});

it("ほかの条件が欠けても要確認にする", () => {
  const ok = world({});
  expect(passes(ok)).toBe(true);
  expect(passes({ ...ok, bedrock: { ...run, observationCompleted: false } })).toBe(false);
  expect(passes({ ...ok, bedrock: { ...run, errors: { ...run.errors, tick: { TICK_STOPPED: 1 } } } })).toBe(false);
  expect(passes({ ...ok, bedrockPlayer: run })).toBe(false);
  expect(passes({ ...ok, rewrites: [{ id: "x", status: "unsupported" }] })).toBe(false);
});

it("検証モードの回は、比べた回数を読めて不一致がないことを条件に足す (#1596)", () => {
  const reused = (reuse: Measured["bedrock"]["reuse"]) => passes({ ...world({}), bedrock: { ...run, ...(reuse && { reuse }) } });
  expect(reused({ counts: { hits: { scores: 3 }, mismatches: 0 }, mismatches: [] })).toBe(true);
  expect(reused({ counts: { hits: { scores: 3 }, mismatches: 1 }, mismatches: ["scores"] })).toBe(false);
  expect(reused({ counts: null, mismatches: [] })).toBe(false);
});

it("手順があれば、どの操作の後にも止まらないことを条件に足す (#1520)", () => {
  const actions = parseActions(JSON.stringify({ actions: [{ do: "press", at: [1, 2, 3], label: "a|b" }, { do: "wait", ticks: 5 }] }));
  const one = (index: number, more = {}) => ({ index, done: true, stopped: false, runTick: { ticks: 20, max: 7, over50: 0 }, started: 2, failedLines: {}, slowTicks: 0, ...more });
  const operated = (results: ReturnType<typeof one>[], actionsCompleted = true): Measured => ({ ...world({}), actions,
    bedrockActions: { ...run, player: { spawned: true, inventory: null, candidates: null, clicks: [], clicksCompleted: false, actions: results, actionsCompleted } } });
  const cells = (w: Measured) => row(w)!.split(" | ").slice(-2).join(" ");
  expect(cells(operated([one(0), one(1)]))).toBe("2 件とも停止なし 通過 |");
  expect(cells(operated([one(0, { stopped: true })]))).toBe("1 / 2 件目で停止 要確認 |");
  expect(cells(operated([one(0), one(1, { done: false, error: "too far" })]))).toBe("1 / 2 件を行えなかった 要確認 |");
  // BDS が途中で落ちると、結果が足りないまま終わる
  expect(cells(operated([one(0)], false))).toBe("1 / 2 件で中断 要確認 |");
  expect(passes({ ...world({}), actions })).toBe(false);
  const text = markdown({ commit: "0000000", dirty: false, createdAt: "", ticks: 600, clicks: 10, worlds: [{ ...operated([one(0, { stopped: true, failedLines: { "COMMAND_FAILED no_entity": 3 } })]), ok: false }] });
  expect(text).toContain("| demo.mcworld | 1 | ボタン・レバー 1 2 3：a\\|b | ○ | 止まった | 7 / 20 | 0 | 0 | 2 | COMMAND_FAILED no_entity 3 |");
  expect(text).toContain("| demo.mcworld | 2 | 待つ 5 tick | 未実行 |");
});

it("操作の手順の誤りを、何件目かと一緒に知らせる (#1520)", () => {
  const parse = (...actions: unknown[]) => () => parseActions(JSON.stringify({ actions }));
  expect(parse({ do: "stand", at: [0, 1, 2], hold: 3 })()).toEqual([{ do: "stand", at: [0, 1, 2], hold: 3, ticks: 20 }]);
  expect(parse()).toThrow("1〜1000 件");
  expect(parse({ do: "wait", ticks: 1 }, { do: "fly" })).toThrow("2 件目: do は");
  expect(parse({ do: "wait" })).toThrow("ticks が必要");
  expect(parse({ do: "press", at: [0.5, 1, 2] })).toThrow("at は [x, y, z]");
  expect(parse({ do: "stand", at: [0, 1, 2] })).toThrow("hold は");
  expect(parse({ do: "press", at: [0, 1, 2], hold: 3 })).toThrow("使えない項目があります: hold");
  // 判定・着地・道具の操作 (#1595)
  const steps = [
    { do: "move", to: [0.5, 1, 2.5], land: true, ticks: 20 }, { do: "hold", item: "minecraft:iron_pickaxe", ticks: 20 },
    { do: "break", at: [0, 1, 2], ticks: 20 }, { do: "jump", ticks: 12 },
    { do: "expect", storage: "demo:", key: "solved", value: 2, ticks: 100 }, { do: "expect", at: [0, 1, 2], block: "minecraft:air", ticks: 20 },
  ];
  expect(parse(...steps)()).toEqual(steps);
  expect(steps.map((step) => describeAction(step as PlayerAction))).toEqual([
    "移動 0.5 1 2.5（着地を確かめる）", "持つ minecraft:iron_pickaxe", "壊す 0 1 2", "跳ぶ", "判定 demo: solved = 2", "判定 0 1 2 = minecraft:air",
  ]);
  expect(parse({ do: "expect", storage: "demo:", key: "solved" })).toThrow("storage・key・value か、at・block の組");
  expect(parse({ do: "expect", storage: "demo:", key: "a", value: 1, at: [0, 1, 2], block: "minecraft:air" })).toThrow("の組");
  expect(parse({ do: "hold", item: "" })).toThrow("item は空でない文字列");
  expect(parse({ do: "move", to: [0, 1, 2], land: 1 })).toThrow("land は");
  expect(() => readActions(fileURLToPath(new URL("../packages/bridge/src/representative-map/handoff-actions.json", import.meta.url)))).not.toThrow();
});
