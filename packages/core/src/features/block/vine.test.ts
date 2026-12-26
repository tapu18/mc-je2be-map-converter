import { expect, it } from "vitest";
import type { Block } from "../../runtime/context.ts";
import { vineCandidates, vineGrowth, vinePart } from "./vine.ts";

const block = (id: string, states: Record<string, string> = {}): Block => ({ kind: "block", id: `minecraft:${id}`, states, tag: false });

it("tells the stem of a vine from its tip by whether the vine goes on", () => {
  const tip = block("kelp", { age: "0" }), stem = block("kelp_plant");
  expect(vineCandidates([tip, stem], true)).toEqual([stem]);
  expect(vineCandidates([tip, stem], false)).toEqual([tip]);
  // Nothing to choose from.
  expect(vineCandidates([stem], false)).toEqual([stem]);
});

it("knows the direction in which each vine grows", () => {
  expect(vineGrowth("minecraft:kelp")).toMatchObject({ dy: 1 });
  expect(vineGrowth("minecraft:weeping_vines")).toMatchObject({ dy: -1 });
  expect(vineGrowth("minecraft:cave_vines_body_with_berries")?.ids).toContain("minecraft:cave_vines");
  expect(vineGrowth("minecraft:vine")).toBeUndefined();
  expect(["minecraft:cave_vines", "minecraft:cave_vines_plant", "minecraft:vine"].map(vinePart)).toEqual(["tip", "stem", undefined]);
});
