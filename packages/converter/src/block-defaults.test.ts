import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { loadBlockDefaults } from "./block-defaults.ts";

it("adds the states that Java 1.20.2 gave to older blocks (#1667)", () => {
  const dir = mkdtempSync(join(tmpdir(), "block-defaults-")), file = join(dir, "blocks.json");
  const state = (properties?: Record<string, string>) => ({ states: [{ default: true, ...(properties && { properties }) }] });
  try {
    // From the blocks.json of 1.20.1, and one block of 1.20.2.
    writeFileSync(file, JSON.stringify({
      "minecraft:barrier": state(), "minecraft:player_head": state({ rotation: "0" }), "minecraft:wither_skeleton_wall_skull": state({ facing: "north" }),
      "minecraft:piston_head": state({ facing: "north", short: "false", type: "normal" }), "minecraft:stone": state(), "minecraft:zombie_head": state({ powered: "true", rotation: "0" }),
    }));
    const defaults = loadBlockDefaults(file);
    expect(defaults("minecraft:barrier")).toEqual({ waterlogged: "false" });
    expect(defaults("minecraft:player_head")).toEqual({ powered: "false", rotation: "0" });
    expect(defaults("minecraft:wither_skeleton_wall_skull")).toEqual({ facing: "north", powered: "false" });
    expect(defaults("minecraft:piston_head")).toEqual({ facing: "north", short: "false", type: "normal" });
    expect(defaults("minecraft:stone")).toBeUndefined();
    expect(defaults("minecraft:zombie_head")).toEqual({ powered: "true", rotation: "0" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
