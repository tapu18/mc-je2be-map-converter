import { expect, it } from "vitest";
import { Scoreboard } from "./scores.ts";

it("スコアボードの変更だけが revision を進める (#770)", () => {
  const scores = new Scoreboard();
  const step = (change: () => unknown) => { const before = scores.revision; change(); return scores.revision - before; };
  expect(step(() => scores.addObjective("a"))).toBe(1);
  expect(step(() => scores.addObjective("a"))).toBe(0);
  expect(step(() => scores.set("x", "a", 1))).toBe(1);
  expect(step(() => scores.set("x", "missing", 1))).toBe(0);
  expect(step(() => scores.get("x", "a"))).toBe(0);
  expect(step(() => scores.change("x", "a", 2))).toBe(1);
  expect(step(() => scores.operation("x", "a", "+=", "y", "a"))).toBeGreaterThan(0);
  expect(step(() => scores.setDisplaySlot("sidebar", "a"))).toBe(1);
  expect(step(() => scores.setDisplayName("a", "A"))).toBe(1);
  expect(step(() => scores.reset("x"))).toBeGreaterThan(0);
  expect(step(() => scores.removeObjective("a"))).toBe(1);
});

it("どれかの objective にスコアを持つ保持者だけを * の対象にする (#1060)", () => {
  const scores = new Scoreboard();
  expect(scores.trackedHolders()).toEqual([]);
  scores.addObjective("a"); scores.addObjective("b");
  scores.set("x", "a", 1); scores.set("y", "b", 2); scores.set("x", "b", 3);
  expect(scores.trackedHolders().sort()).toEqual(["x", "y"]);
  scores.reset("x", "a"); expect(scores.trackedHolders().sort()).toEqual(["x", "y"]);
  scores.reset("x", "b"); expect(scores.trackedHolders()).toEqual(["y"]);
  scores.removeObjective("b"); expect(scores.trackedHolders()).toEqual([]);
});

it("変更した objective だけに印を付ける (#573)", () => {
  const scores = new Scoreboard();
  const take = () => [...scores.takeChanged()].sort();
  scores.addObjective("a"); scores.addObjective("b", "trigger");
  expect(take()).toEqual(["a", "b"]);
  scores.set("x", "a", 1);
  expect(take()).toEqual(["a"]);
  scores.set("x", "a", 1); scores.get("x", "b");
  expect(take()).toEqual([]);
  scores.setDisplaySlot("sidebar", "a"); expect(take()).toEqual(["a"]);
  scores.setDisplaySlot("sidebar", "b"); expect(take()).toEqual(["a", "b"]);
  expect(scores.setTriggerEnabled("x", "b", true)).toBe(true); expect(take()).toEqual(["b"]);
  expect(scores.setTriggerEnabled("x", "b", true)).toBe(false); expect(take()).toEqual([]);
  expect(scores.setTriggerEnabled("x", "a", true)).toBe(false);
  scores.setPlayerName("x", "a", "X"); expect(take()).toEqual(["a"]);
  scores.reset("x"); expect(take()).toEqual(["a", "b"]);
  scores.set("y", "b", 2); take();
  expect(scores.removeScore("y", "b")).toBe(true); expect(take()).toEqual(["b"]);
  scores.removeObjective("a"); expect(take()).toEqual(["a"]);
});
