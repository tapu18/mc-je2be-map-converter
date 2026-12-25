import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { build } from "esbuild";
import { BedrockServer, bridgeScriptApiVersion } from "@je2be/bridge";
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
        "minecraft:persistent": {},
        "minecraft:health": { value: 20, max: 20 },
        "minecraft:interact": { interactions: [{ on_interact: { event: "probe:clicked" }, swing: false }] },
      },
      component_groups: {
        wide: { "minecraft:collision_box": { width: 2.5, height: 1.5 } },
        feedback: { "minecraft:interact": { interactions: [{ on_interact: { event: "probe:clicked_feedback" }, swing: true }] } },
      },
      events: {
        "probe:wide": { add: { component_groups: ["wide"] } },
        "probe:feedback": { add: { component_groups: ["feedback"] } },
        "probe:clicked": {},
        "probe:clicked_feedback": {},
      },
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

async function call(bds: BedrockServer, op: string): Promise<unknown> {
  const from = bds.log.length;
  bds.console(`scriptevent probe:interaction ${op}`);
  await bds.waitForLog(line => line.includes(`CLICK_PROBE {"op":"${op}"`), 30_000, op);
  const reply = jsonLines<{ result?: unknown; error?: string }>(bds.log, "CLICK_PROBE", from)[0];
  if (!reply || reply.error) throw new Error(reply?.error ?? "missing click probe response");
  return reply.result;
}

it("compares aimed GameTest actions and restores the custom interaction after a BDS restart", async () => {
  const dir = createDataPack();
  try {
    await writePack(dir);
    let bds = await BedrockServer.start({ behaviorPacks: [dir] });
    try {
      const expected = JSON.parse(readFileSync(new URL("./results.json", import.meta.url), "utf8"));
      // `fill` places nothing until every chunk of its range is loaded (#1464).
      await expect.poll(async () => (await bds.exec("fill 5 79 6 19 79 13 stone")).result?.successCount, {timeout: 20_000}).toBe(1);
      const compare = await call(bds, "compare");
      bds = await bds.restart();
      const reload = await call(bds, "snapshot");
      expect({ compare, reload }).toEqual(expected);
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
