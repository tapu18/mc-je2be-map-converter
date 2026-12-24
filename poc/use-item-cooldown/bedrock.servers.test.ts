import { rmSync } from "node:fs";
import { BedrockServer } from "@je2be/bridge";
import { expect, it } from "vitest";
import { createDataPack, jsonLines } from "../../packages/bridge/src/poc-kit.ts";
import { writePack } from "../advancement-triggers/pack.ts";

it("measures", async () => {
  const dir = createDataPack();
  try {
    await writePack(dir, "../use-item-cooldown/probe.ts");
    const bds = await BedrockServer.start({ behaviorPacks: [dir] });
    try {
      bds.console("scriptevent probe:use run");
      const done = await bds.waitForLog(l => l.includes("USE_PROBE_DONE"), 60_000, "use probe");
      for (const r of jsonLines<any>(bds.log, "USE_PROBE")) console.log(JSON.stringify(r));
      expect(done.trim()).toMatch(/USE_PROBE_DONE$/);
    } finally { await bds.stop(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
