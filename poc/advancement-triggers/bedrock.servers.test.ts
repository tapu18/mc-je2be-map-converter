import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BedrockServer, bridgeScriptApiVersion } from "@je2be/bridge";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { createDataPack, jsonLines } from "../../packages/bridge/src/poc-kit.ts";

async function writePack(dir: string) {
  const manifestPath = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.modules.push({ type: "script", language: "javascript", uuid: randomUUID(), version: [0, 1, 0], entry: "scripts/main.js" });
  manifest.dependencies = [
    { module_name: "@minecraft/server", version: bridgeScriptApiVersion() },
    { module_name: "@minecraft/server-gametest", version: "1.0.0-beta" },
  ];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  mkdirSync(join(dir, "entities"));
  writeFileSync(join(dir, "entities/interaction.json"), JSON.stringify({
    format_version: "1.21.0",
    "minecraft:entity": {
      description: { identifier: "probe:interaction", is_summonable: true },
      components: {
        "minecraft:collision_box": { width: 0.5, height: 0.5 },
        "minecraft:physics": { has_gravity: false, has_collision: false },
        "minecraft:health": { value: 20, max: 20 },
        "minecraft:interact": { interactions: [{ on_interact: { event: "probe:clicked" }, swing: false }] },
      },
      events: { "probe:clicked": {} },
    },
  }));
  await build({
    entryPoints: [fileURLToPath(new URL("./probe.ts", import.meta.url))],
    outfile: join(dir, "scripts/main.js"),
    bundle: true,
    format: "esm",
    external: ["@minecraft/server", "@minecraft/server-gametest"],
  });
}

it("observes BDS advancement inputs against the per-tick player sample", async () => {
  const dir = createDataPack();
  try {
    await writePack(dir);
    const bds = await BedrockServer.start({ behaviorPacks: [dir] });
    try {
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
