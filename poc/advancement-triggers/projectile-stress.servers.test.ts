import { rmSync } from "node:fs";
import { BedrockServer } from "@je2be/bridge";
import { expect, it } from "vitest";
import { createDataPack } from "../../packages/bridge/src/poc-kit.ts";
import { writePack } from "./pack.ts";

// Reproduces #622: run with JE2BE_PROJECTILE_STRESS=1 (optionally JE2BE_PROJECTILE_STRESS_MODES=random,adult,adult-tp; each mode takes about 3.5 minutes).
it.skipIf(process.env.JE2BE_PROJECTILE_STRESS !== "1")("counts the tick of the first hit of repeated owned arrows on BDS", async () => {
  const dir = createDataPack();
  try {
    await writePack(dir, "./projectile-stress.ts");
    const bds = await BedrockServer.start({ behaviorPacks: [dir] });
    try {
      // `fill` places nothing until every chunk of its range is loaded (#1464).
      await expect.poll(async () => (await bds.exec("fill 5 79 5 16 79 16 stone")).result?.successCount, {timeout: 20_000}).toBe(1);
      bds.console(`scriptevent probe:projectile-stress ${process.env.JE2BE_PROJECTILE_STRESS_MODES ?? "random,adult-tp"}`);
      const done = await bds.waitForLog(line => line.includes("PROJECTILE_STRESS_DONE"), 540_000, "projectile stress");
      console.log(done);
      expect(done).toMatch(/PROJECTILE_STRESS_DONE \{/);
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 600_000);
