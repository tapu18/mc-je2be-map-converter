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
