import { expect, it } from "vitest";
import type { Block } from "../../runtime/context.ts";
import { pistonCandidates } from "./piston.ts";

const base = (id: string): Block[] => ["false", "true"].map(extended => ({ kind: "block", id: `minecraft:${id}`, states: { extended, facing: "up" }, tag: false }));

it("reads the state of a moving piston base as Java shows it", () => {
  const both = base("sticky_piston"), [retracted, extended] = both;
  expect(pistonCandidates(both, "Expanding")).toEqual([extended]);
  expect(pistonCandidates(both, "Expanded")).toEqual([extended]);
  expect(pistonCandidates(both, "Retracted")).toEqual([retracted]);
  expect(pistonCandidates(both, "Retracting")).toEqual([{ kind: "block", id: "minecraft:moving_piston", states: { facing: "up", type: "sticky" }, tag: false }]);
  expect(pistonCandidates(base("piston"), "Retracting")).toMatchObject([{ states: { type: "normal" } }]);
  // Without the component the condition stays ambiguous.
  expect(pistonCandidates(both, undefined)).toBe(both);
});
