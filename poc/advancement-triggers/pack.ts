import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bridgeScriptApiVersion } from "@je2be/bridge";
import { build } from "esbuild";

/** Adds the script module, GameTest dependency and the probe entity to a pack from `createDataPack`. */
export async function writePack(dir: string, entry = "./probe.ts") {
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
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
    outfile: join(dir, "scripts/main.js"),
    bundle: true,
    format: "esm",
    external: ["@minecraft/server", "@minecraft/server-gametest"],
  });
}
