import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BedrockServer } from "@je2be/bridge";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { createDataPack, jsonLines } from "../../packages/bridge/src/poc-kit.ts";

const resultsFile = fileURLToPath(new URL("./results.json", import.meta.url));

it("measures applyDamage on BDS (#962)", async () => {
  const pack = createDataPack();
  try {
    const manifestPath = join(pack, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.modules.push({type: "script", language: "javascript", uuid: randomUUID(), version: [0, 1, 0], entry: "scripts/main.js"});
    manifest.dependencies = [{module_name: "@minecraft/server", version: "beta"}, {module_name: "@minecraft/server-gametest", version: "beta"}];
    writeFileSync(manifestPath, JSON.stringify(manifest));
    await build({
      entryPoints: [fileURLToPath(new URL("./probe.ts", import.meta.url))], outfile: join(pack, "scripts/main.js"),
      bundle: true, format: "esm", external: ["@minecraft/server", "@minecraft/server-gametest"],
    });
    const bds = await BedrockServer.start({behaviorPacks: [pack], betaApis: true});
    try {
      for (const command of ["tickingarea add 0 -64 0 63 -40 63 damage_probe", "gamerule doMobSpawning false", "gamerule naturalRegeneration false", "gamerule doMobLoot false", "time set noon"]) {
        expect((await bds.exec(command)).ok, command).toBe(true);
      }
      bds.console("scriptevent je2be:damage_probe");
      await bds.waitForLog(line => line.includes('DAMAGE {"name":"done"'), 240_000, "damage probe");
      const results = Object.fromEntries(jsonLines<{name: string; value: unknown}>(bds.log, "DAMAGE").map(({name, value}) => [name, value]));
      if (process.env.JE2BE_RECORD) writeFileSync(resultsFile, JSON.stringify(results, null, 1) + "\n");
      expect(results).toEqual(JSON.parse(readFileSync(resultsFile, "utf8")));
    } finally { await bds.stop(); }
  } finally { rmSync(pack, {recursive: true, force: true}); }
}, 300_000);
