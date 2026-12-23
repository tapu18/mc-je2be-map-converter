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

it("orders like comparing the key pairs, also for repeated IDs and IDs past the exact range (#1281)", () => {
  const reference = (ids: readonly string[]) => ids.map((id, index) => ({id, index, key: spawnOrderKey(id)})).sort((a, b) => {
    if (!a.key || !b.key) return a.key ? -1 : b.key ? 1 : a.index - b.index;
    return a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.index - b.index;
  }).map(entry => entry.index);
  const order = (ids: readonly string[]) => sortBySpawnOrder(ids.map((id, index) => ({id, index})), item => item.id).map(item => item.index);
  let seed = 1;
  const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
  const ids = Array.from({length: 500}, () => String(-Math.ceil(random() * 6) * 2 ** 32 + Math.floor(random() * 2 ** 32)));
  ids.push("x", String(2 ** 32 + 5), "0", "4294967295", "y", String(-(2 ** 21) * 2 ** 32 + 7));
  expect(new Set(ids).size).toBe(ids.length);
  expect(order(ids)).toEqual(reference(ids));
  const repeated = [...ids.slice(0, 20), ids[3]!, ids[7]!];
  expect(order(repeated)).toEqual(reference(repeated));
});
