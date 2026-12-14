import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer } from "@je2be/bridge";
import { jsonLines } from "../../packages/bridge/src/poc-kit.ts";

async function writePack(dir: string) {
  const put = (path: string, value: object) => {
    const filename = join(dir, path);
    mkdirSync(dirname(filename), {recursive: true});
    writeFileSync(filename, JSON.stringify(value));
  };
  put("manifest.json", {
    format_version: 2,
    header: {name: "Mannequin PoC", description: "#1038", uuid: "cb852595-420d-4fb9-a8da-98c620e39f0f", version: [1, 0, 0], min_engine_version: [1, 26, 70]},
    modules: [
      {type: "data", uuid: "fa0efbac-1146-495c-9347-ec23a08982e1", version: [1, 0, 0]},
      {type: "script", language: "javascript", uuid: "7b93f1c9-1cb7-4e70-81ef-29b8a1d2205d", version: [1, 0, 0], entry: "scripts/main.js"},
    ],
    dependencies: [{module_name: "@minecraft/server", version: "2.11.0"}],
  });
  put("entities/mannequin.json", {
    format_version: "1.21.0",
    "minecraft:entity": {
      description: {
        identifier: "probe:mannequin", is_spawnable: false, is_summonable: true,
        properties: {"probe:pose": {type: "enum", values: ["standing", "crouching"], default: "standing", client_sync: true}},
      },
      components: {
        "minecraft:physics": {has_gravity: false, has_collision: false},
        "minecraft:pushable": {is_pushable: false, is_pushable_by_piston: false},
        "minecraft:collision_box": {width: 0.6, height: 1.8},
        "minecraft:persistent": {},
        "minecraft:health": {value: 20, max: 20},
        "minecraft:damage_sensor": {triggers: [{cause: "all", deals_damage: false}]},
        "minecraft:scale": {value: 1},
        "minecraft:equipment": {table: "loot_tables/mannequin.json"},
      },
      component_groups: {scaled: {"minecraft:scale": {value: 1.2}}},
      events: {"probe:scale_1_2": {add: {component_groups: ["scaled"]}}},
    },
  });
  put("loot_tables/mannequin.json", {pools: []});
  await build({
    entryPoints: [fileURLToPath(new URL("./probe.ts", import.meta.url))],
    outfile: join(dir, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/server"],
  });
}

async function call(bds: BedrockServer, op: string): Promise<unknown> {
  const from = bds.log.length;
  bds.console(`scriptevent probe:mannequin ${op}`);
  await bds.waitForLog(line => line.includes(`MANNEQUIN_PROBE {"op":"${op}"`), 30_000, op);
  const reply = jsonLines<{result?: unknown; error?: string}>(bds.log, "MANNEQUIN_PROBE", from)[0];
  if (!reply || reply.error) throw Error(reply?.error ?? "missing mannequin probe response");
  return reply.result;
}

it("compares a custom mannequin with a vanilla armor stand and reloads its initial state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-mannequin-"));
  try {
    await writePack(dir);
    let bds = await BedrockServer.start({behaviorPacks: [dir], tickingArea: [0, 0, 15, 15]});
    try {
      const saved = {
        placed: {
          position: {x: 4.5, y: 90, z: 4.5},
          rotation: {x: 0, y: 37},
          tags: ["placed"],
          score: 17,
          pose: "crouching",
          scale: 1.2,
          mainHand: true,
          scriptEquippable: false,
        },
        customCount: 1,
        standCount: 1,
        selectsJavaType: false,
        selectsPositionAndScore: true,
      };
      expect(await call(bds, "setup")).toEqual({
        ...saved, summoned: true, stayed: true, standFalls: true, damage: false, healthAfterDamage: 20,
        killed: true, killedCount: 0, equip: true, equipped: true, clear: true, cleared: true,
        crouching: "crouching", standing: "standing",
      });
      bds = await bds.restart();
      expect(await call(bds, "snapshot")).toEqual(saved);
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
