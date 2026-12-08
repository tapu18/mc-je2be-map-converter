import { expect, it } from "vitest";
import { sortBySpawnOrder, spawnOrderKey } from "./spawn-order.ts";

it("orders measured BDS entity IDs by creation across restarts (#736)", () => {
  // getEntities() order observed in BDS 1.26.66.1 after spawning a1, a2, restart, b1, b2, restart, c1.
  const observed = [
    ["nb2", "-12884901886"], ["na2", "-8589934590"], ["nc1", "-17179869183"], ["nb1", "-12884901887"], ["na1", "-8589934591"],
  ] as const;
  expect(sortBySpawnOrder(observed, ([, id]) => id).map(([name]) => name)).toEqual(["na1", "na2", "nb1", "nb2", "nc1"]);
});

it("keeps IDs outside the measured format in their original order after the ordered ones", () => {
  expect(spawnOrderKey("not-a-number")).toBeUndefined();
  expect(spawnOrderKey("-99999999999999999999")).toBeUndefined();
  expect(sortBySpawnOrder(["x", "-8589934590", "y", "-8589934591"], id => id)).toEqual(["-8589934591", "-8589934590", "x", "y"]);
});
