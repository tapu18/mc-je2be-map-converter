import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { BedrockServer, bridgeScriptApiVersion } from "@je2be/bridge";
import { expect, it } from "vitest";
import { createDataPack, jsonLines } from "../../packages/bridge/src/poc-kit.ts";

function writePack(dir: string) {
  const manifestPath = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.modules.push({
    type: "script", language: "javascript", uuid: randomUUID(), version: [0, 1, 0], entry: "scripts/main.js",
  });
  manifest.dependencies = [
    { module_name: "@minecraft/server", version: bridgeScriptApiVersion() },
    { module_name: "@minecraft/server-gametest", version: "1.0.0-beta" },
    { module_name: "@minecraft/server-ui", version: "2.0.0" },
  ];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  mkdirSync(join(dir, "scripts"));
  copyFileSync(fileURLToPath(new URL("./probe.js", import.meta.url)), join(dir, "scripts/main.js"));
  mkdirSync(join(dir, "entities"));
  writeFileSync(join(dir, "entities/target.json"), JSON.stringify({
    format_version: "1.21.0",
    "minecraft:entity": {
      description: { identifier: "probe:target", is_summonable: true },
      components: {
        "minecraft:collision_box": { width: 0.75, height: 1.5 },
        "minecraft:physics": { has_gravity: false, has_collision: false },
        "minecraft:health": { value: 20, max: 20 },
      },
    },
  }));
  mkdirSync(join(dir, "functions"));
  writeFileSync(join(dir, "functions/probe_click.mcfunction"), [
    "scoreboard players add @s click_probe 10",
    "setblock ~1 ~ ~ gold_block",
  ].join("\n"));
}

it("measures form attempts, injected selection, and in-world interactions on BDS", async () => {
  const dir = createDataPack();
  try {
    writePack(dir);
    const bds = await BedrockServer.start({ behaviorPacks: [dir] });
    try {
      const from = bds.log.length;
      bds.console("scriptevent probe:click start");
      await bds.waitForLog(line => line.includes("TELLRAW_PROBE {"), 30_000, "tellraw probe");
      const [reply] = jsonLines<{ result?: unknown; error?: string }>(bds.log, "TELLRAW_PROBE", from);
      if (!reply?.result) throw new Error(reply?.error ?? "missing probe result");
      expect(reply.result).toEqual(JSON.parse(readFileSync(new URL("./results-bedrock.json", import.meta.url), "utf8")));
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
