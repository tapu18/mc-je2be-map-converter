import { expect, it } from "vitest";
import { Scoreboard } from "./scores.ts";

it("変わったキーと、取り出した時点の値だけを watch に記録する (#770, #1365)", () => {
  const scores = new Scoreboard();
  const watch = scores.watch(), late = scores.watch();
  const take = (from = watch) => { const changes = from.take(); return changes && {labels: [...changes.labels], scores: [...changes.scores].map(([id, holders]) => [id, [...holders]]), slots: [...changes.slots]}; };
  const only = (changes: Partial<NonNullable<ReturnType<typeof take>>>) => ({labels: [], scores: [], slots: [], ...changes});
  expect(take()).toBeUndefined();
  scores.addObjective("a"); expect(take()).toEqual(only({labels: [["a", undefined]]}));
  scores.addObjective("a"); scores.set("x", "missing", 1); scores.reset("x"); scores.removeObjective("missing"); expect(take()).toBeUndefined();
  scores.set("x", "a", 1); scores.change("x", "a", 2); expect(take()).toEqual(only({scores: [["a", [["x", undefined]]]]}));
  scores.set("x", "a", 3); scores.get("x", "a"); expect(take()).toBeUndefined();
  scores.operation("x", "a", "><", "y", "a"); expect(take()).toEqual(only({scores: [["a", [["y", undefined], ["x", 3]]]]}));
  scores.removeScore("x", "a"); expect(take()).toEqual(only({scores: [["a", [["x", 0]]]]}));
  scores.setDisplaySlot("sidebar", "a"); expect(take()).toEqual(only({slots: [["sidebar", undefined]]}));
  scores.setDisplayName("a", "A"); scores.setDisplayName("a", "B"); expect(take()).toEqual(only({labels: [["a", "a"]]}));
  scores.removeObjective("a"); expect(take()).toEqual({labels: [["a", "B"]], scores: [["a", [["y", 3]]]], slots: [["sidebar", "a"]]});
  // Another watch keeps its own changes, from before all of the above.
  expect(take(late)).toEqual({labels: [["a", undefined]], scores: [["a", [["x", undefined], ["y", undefined]]]], slots: [["sidebar", undefined]]});
  watch.stop(); scores.addObjective("b"); expect(take()).toBeUndefined();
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
