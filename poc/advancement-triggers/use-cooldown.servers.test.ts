import { rmSync, writeFileSync } from "node:fs";
import { BedrockServer } from "@je2be/bridge";
import { expect, it } from "vitest";
import { createDataPack, jsonLines } from "../../packages/bridge/src/poc-kit.ts";
import { writePack } from "./pack.ts";

type Trial = { group: string; item: string; hold: number; gap: number; late: number; stall: number; first: boolean; attempts: [ticks: number, ms: number, accepted: boolean][] };

it("refuses the next useItemInSlot for ten ticks after an accepted one", async () => {
  const dir = createDataPack();
  try {
    await writePack(dir, "./use-cooldown.ts");
    const bds = await BedrockServer.start({ behaviorPacks: [dir] });
    try {
      bds.console("scriptevent probe:use run");
      const done = await bds.waitForLog((line) => line.includes("USE_PROBE_DONE"), 120_000, "use probe");
      expect(done.trim()).toMatch(/USE_PROBE_DONE$/);
      const trials = jsonLines<Trial>(bds.log, "USE_PROBE");
      if (process.env.JE2BE_RECORD === "1") {
        writeFileSync(new URL("./results-use-cooldown.json", import.meta.url), `[\n${trials.map((t) => `  ${JSON.stringify(t)}`).join(",\n")}\n]\n`);
      }
      expect(trials).toHaveLength(36);
      for (const trial of trials) {
        const label = JSON.stringify(trial);
        expect(trial.first, label).toBe(true);
        // 受理された tick は記録だけにする。CI では 10 tick 目でも拒否されたことがある（#1287）
        expect(trial.attempts.filter(([ticks, , accepted]) => accepted && ticks < 10), label).toEqual([]);
        expect(trial.attempts.at(-1)![2], label).toBe(true);
      }
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
