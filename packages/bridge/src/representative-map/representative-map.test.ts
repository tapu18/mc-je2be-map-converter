import { expect, it } from "vitest";
import { representativeMap } from "./click-ui.ts";
import { validateRepresentativeMap } from "./run.ts";

const sectionIds = ["blocks", "progress", "circuits", "entities", "players", "advancements", "click-ui"];

it("assembles all seven sections without overlapping bounds, buttons or IDs", () => {
  expect(representativeMap.sections.map((s) => s.id)).toEqual(sectionIds);
  const datapack = validateRepresentativeMap(representativeMap);
  // Each section's functions and advancements reach the merged pack unchanged.
  const functions = representativeMap.sections.flatMap((s) => Object.keys(s.datapack?.functions ?? {}));
  expect(Object.keys(datapack.functions).sort()).toEqual(functions.sort());
  const advancements = representativeMap.sections.flatMap((s) => Object.keys(s.datapack?.advancements ?? {}));
  expect(Object.keys(datapack.advancements ?? {}).sort()).toEqual(advancements.sort());
  expect(representativeMap.players).toEqual(["ReprPlayer", "ReprAdvance", "ReprClick"]);
});

it("rejects overlapping sections and duplicated function IDs", () => {
  const [first, second] = representativeMap.sections;
  expect(() => validateRepresentativeMap({ ...representativeMap, sections: [first!, { ...second!, bounds: first!.bounds }] }))
    .toThrow("区画の範囲が重なっています");
  const copy = { ...second!, id: "copy", bounds: { from: [0, 300, 0] as [number, number, number], to: [1, 301, 1] as [number, number, number] },
    commandBlocks: [], buttons: [], steps: [] };
  expect(() => validateRepresentativeMap({ ...representativeMap, sections: [second!, copy] })).toThrow("関数 ID が重複しています");
});
