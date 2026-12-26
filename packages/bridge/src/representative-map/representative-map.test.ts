import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { representativeMap } from "./reward-room.ts";
import { advancementSection } from "./advancements.ts";
import { mapRules, summarizeConversionReport, summarizeTickCost, validateRepresentativeMap } from "./run.ts";

const sectionIds = ["blocks", "progress", "circuits", "entities", "players", "advancements", "click-ui", "data-room", "reward-room"];

it("assembles all nine sections without overlapping bounds, buttons or IDs", () => {
  expect(representativeMap.sections.map((s) => s.id)).toEqual(sectionIds);
  const datapack = validateRepresentativeMap(representativeMap);
  // Each section's functions and advancements reach the merged pack unchanged.
  const functions = representativeMap.sections.flatMap((s) => Object.keys(s.datapack?.functions ?? {}));
  expect(Object.keys(datapack.functions).sort()).toEqual(functions.sort());
  const advancements = representativeMap.sections.flatMap((s) => Object.keys(s.datapack?.advancements ?? {}));
  expect(Object.keys(datapack.advancements ?? {}).sort()).toEqual(advancements.sort());
  const tables = representativeMap.sections.flatMap(section => Object.keys(section.datapack?.lootTables ?? {}));
  expect(Object.keys(datapack.lootTables ?? {}).sort()).toEqual(tables.sort());
  expect(tables).toHaveLength(2);
  expect(representativeMap.players).toEqual(["ReprPlayer", "ReprAdvance", "ReprClick", "ReprData", "ReprReward"]);
});

it("keeps hostile mobs and the clock still in every built map (#806)", () => {
  expect(mapRules).toEqual(expect.arrayContaining(["gamerule minecraft:spawn_mobs false", "gamerule minecraft:advance_time false"]));
});

it("lets a client finish the advancement station from the map alone (#806)", () => {
  const hunger = advancementSection.buttons.find((b) => b.label === "空腹にする")!;
  const block = advancementSection.commandBlocks.find((b) => b.pos.join() === [hunger.pos[0], hunger.pos[1] - 1, hunger.pos[2]].join())!;
  expect(block.command).toContain("effect give @s minecraft:hunger");
  // The automated route uses the same button before each meal, instead of an injected effect.
  expect(advancementSection.steps.filter((s) => "button" in s && s.button === hunger)).toHaveLength(2);
  const setup = advancementSection.setup.join("\n");
  expect(setup).toContain('id:"minecraft:apple",count:4');
  expect(setup).toContain("3 もう一度左");
});

it("shows players Japanese text, on signs short enough for one line (#1600)", () => {
  // Java's sign line is 90 px wide. Full-width glyphs take 9 px and ASCII at most 6 px.
  const width = (line: string) => [...line].reduce((n, c) => n + (c.charCodeAt(0) < 0x80 ? 6 : 9), 0);
  const japanese = /[\u3040-\u30ff\u4e00-\u9fff]/;
  for (const section of representativeMap.sections) {
    const commands = [...section.setup, ...Object.values(section.datapack?.functions ?? {}).flat(), ...section.commandBlocks.map((b) => b.command)];
    const signs = commands.filter((c) => /setblock \S+ \S+ \S+ \S*sign\W/.test(c));
    expect(signs.length, section.id).toBeGreaterThan(0);
    for (const sign of signs) {
      const messages = /messages:(\[.*?\])\}/.exec(sign)![1]!;
      const quoted = [...messages.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!);
      const lines = quoted.filter((line) => !["text", "click_event", "action", "run_command", "command"].includes(line) && !line.startsWith("/"));
      expect(lines.some((line) => japanese.test(line)), sign).toBe(true);
      for (const line of lines.filter(Boolean)) {
        expect(line, sign).toMatch(japanese);
        expect(width(line), line).toBeLessThanOrEqual(90);
      }
    }
    // Titles, chat, item names and lore, and text displays.
    for (const command of commands) {
      for (const [, text] of command.matchAll(/"?text"?:"([^"]+)"/g)) expect(text, command).toMatch(japanese);
    }
    for (const { label } of section.buttons) expect(label, section.id).toMatch(japanese);
  }
});

it("rejects overlapping sections and duplicated function IDs", () => {
  const [first, second] = representativeMap.sections;
  expect(() => validateRepresentativeMap({ ...representativeMap, sections: [first!, { ...second!, bounds: first!.bounds }] }))
    .toThrow("区画の範囲が重なっています");
  const copy = { ...second!, id: "copy", bounds: { from: [0, 300, 0] as [number, number, number], to: [1, 301, 1] as [number, number, number] },
    commandBlocks: [], buttons: [], steps: [] };
  expect(() => validateRepresentativeMap({ ...representativeMap, sections: [second!, copy] })).toThrow("関数 ID が重複しています");
});

it("summarizes the conversion report by code with unclassified warnings and hazards", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-report-summary-"));
  try {
    const path = join(dir, "world.report.json");
    const warning = (code: string) => ({ code, severity: "info", area: "chain", where: "w", message: "m", remedy: "r" });
    const hazard = { kind: "input_order", at: { pos: [1, 2, 3] }, reason: "r" };
    writeFileSync(path, JSON.stringify({ status: "converted", warnings: [warning("B"), warning("UNCLASSIFIED"), warning("A"), warning("B")], commands: { hazards: [hazard] } }));
    const summary = summarizeConversionReport(path);
    expect(summary).toMatchObject({ path, status: "converted", warnings: 4, hazards: [hazard] });
    expect(Object.entries(summary.codes)).toEqual([["A", 1], ["B", 2], ["UNCLASSIFIED", 1]]);
    expect(summary.unclassified).toEqual([warning("UNCLASSIFIED")]);
    writeFileSync(path, JSON.stringify({ status: "converted", warnings: [] }));
    expect(summarizeConversionReport(path).hazards).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("summarizes tick costs without counting the gap across a restart", () => {
  const cost = summarizeTickCost([
    { samples: [[1000, 2, 1, 10, 2, 2], [1050, 4, 3, 20, 4, 3]], propertyBytes: 10, propertyKeys: 1, stages: { syncScores: [6, 2], "runQueuedChains>execute": [2, 4] } },
    { samples: [[90000, 6, 5, 30, 6, 4], [90060, 8, 7, 40, 8, 5]], propertyBytes: 20, propertyKeys: 2, stages: { syncScores: [2, 2] } },
  ]);
  expect(cost).toEqual({
    ticks: 4,
    runMs: { mean: 5, p50: 4, p95: 8, max: 8, total: 20 },
    commitMs: { mean: 4, p50: 3, p95: 7, max: 7, total: 16 },
    intervalMs: { mean: 55, p50: 50, p95: 60, max: 60, total: 110 },
    instructions: { mean: 25, p50: 20, p95: 40, max: 40, total: 100 },
    branches: { mean: 5, p50: 4, p95: 8, max: 8, total: 20 },
    maxBranches: { mean: 3.5, p50: 3, p95: 5, max: 5, total: 14 },
    propertyBytes: 20, propertyKeys: 2,
    stages: { "runQueuedChains>execute": { ms: 0.5, calls: 1 }, syncScores: { ms: 2, calls: 1 } },
  });
  expect(summarizeTickCost([]).ticks).toBe(0);
});
