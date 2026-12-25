import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { BedrockServer } from "@je2be/bridge";
import { expect, it } from "vitest";
import { createDataPack, jsonLines } from "../../packages/bridge/src/poc-kit.ts";
import { writePack } from "./pack.ts";

it("observes BDS advancement inputs against the per-tick player sample", async () => {
  const dir = createDataPack();
  try {
    await writePack(dir);
    const bds = await BedrockServer.start({ behaviorPacks: [dir] });
    try {
      // `fill` places nothing until every chunk of its range is loaded (#1464).
      await expect.poll(async () => (await bds.exec("fill 5 79 5 16 79 16 stone")).result?.successCount, {timeout: 20_000}).toBe(1);
      bds.console("scriptevent probe:advancements run");
      const done = await bds.waitForLog(line => line.includes("ADVANCEMENT_PROBE_DONE"), 30_000, "advancement probe");
      expect(done.trim()).toMatch(/ADVANCEMENT_PROBE_DONE$/);
      const trials = jsonLines<{ trial: string; sampleTicks: number[]; trace: [number, string, ...unknown[]][] }>(bds.log, "ADVANCEMENT_PROBE");
      const summaries = Object.fromEntries(trials.map(({ trial, sampleTicks, trace }) => {
        expect(sampleTicks.length, trial).toBeGreaterThan(0);
        expect(sampleTicks, trial).toEqual(sampleTicks.map((_, i) => i + 1));
        return [trial, trace];
      }));
      const results = new URL("./results-bedrock.json", import.meta.url);
      if (process.env.JE2BE_RECORD === "1") {
        const entries = Object.entries(summaries).map(([trial, trace]) =>
          `  ${JSON.stringify(trial)}: [\n${trace.map(row => `    ${JSON.stringify(row)}`).join(",\n")}\n  ]`);
        writeFileSync(results, `{\n${entries.join(",\n")}\n}\n`);
      }
      expect(summaries).toEqual(JSON.parse(readFileSync(results, "utf8")));
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
