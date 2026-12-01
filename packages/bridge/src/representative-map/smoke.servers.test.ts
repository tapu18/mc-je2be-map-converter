import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runRepresentativeMap } from "./run.ts";
import { smokeMap } from "./smoke.ts";

it("records and compares the representative map before input, after input, and after restart", async () => {
  const temp = mkdtempSync(join(tmpdir(), "je2be-representative-"));
  try {
    const output = join(temp, "smoke");
    const result = await runRepresentativeMap(smokeMap, output);
    const state = (stage: number, block: string) => ({
      scores: { repr_stage: { stage } },
      blocks: { "8,-60,4": `minecraft:${block}` },
    });
    expect(JSON.parse(readFileSync(join(output, "java.json"), "utf8"))).toEqual([{
      id: "smoke",
      checkpoints: [
        { id: "before-input", state: state(0, "air") },
        { id: "after-input", state: state(1, "gold_block") },
        { id: "after-restart", state: state(1, "gold_block") },
        { id: "after-repeat-input", state: state(1, "gold_block") },
      ],
    }]);
    expect(result.sections, JSON.stringify(result.sections, null, 2)).toMatchObject([{
      id: "smoke",
      status: "一致",
      checkpoints: [
        { id: "before-input", comparison: { completeMatch: true } },
        { id: "after-input", comparison: { completeMatch: true } },
        { id: "after-restart", comparison: { completeMatch: true } },
        { id: "after-repeat-input", comparison: { completeMatch: true } },
      ],
    }]);
    console.log(`representative-map smoke: ${result.elapsedMs} ms (Java, conversion, BDS, and both restarts)`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
