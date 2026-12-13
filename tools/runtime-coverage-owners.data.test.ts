import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CommandParser, MappingLookup, type CommandTreeNode, type RewriteContext } from "@je2be/core";
import { paths } from "../packages/bridge/src/paths.ts";
import { runtimeCommandCoverage, runtimeReasons } from "./runtime-coverage.ts";

// Reason classification with the fixed JE grammar (#680). Sources are synthetic forms of the corpus rows.
describe.skipIf(!existsSync(paths.commandsReport))("runtime coverage reasons and owners", () => {
  const context = (): RewriteContext => ({
    parser: new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt", version: "26.3"}),
    mappings: new MappingLookup({schemaVersion: 1, source: {repository: "fixture", revision: "fixture", javaVersion: "test", bedrockVersion: "test", sha256: {}}, blocks: [], items: []}),
    blockDefaults: () => undefined,
  });
  const reason = (source: string, ctx: RewriteContext) => {
    const verdict = runtimeCommandCoverage(source, ctx);
    return verdict.handled ? verdict.route : verdict.reason;
  };

  it("classifies types BE cannot summon by type, whatever their NBT is", () => {
    const ctx = context();
    for (const source of [
      "summon area_effect_cloud ~ ~ ~ {Tags:[a]}",
      "summon minecraft:fireball ~ ~1 ~ {Tags:[a,b]}",
      "summon oak_boat 1 2 3 {Rotation:[180f,0f],Tags:[a]}",
      "summon item ~ ~ ~ {Item:{id:\"minecraft:stone\",count:1}}",
      "summon painting ~ ~ ~",
    ]) expect(reason(source, ctx), source).toBe("summonType");
    // A summonable type with Tags and Rotation stays in the runtime (#459).
    expect(reason("summon pig ~ ~ ~ {Tags:[a],Rotation:[90f,0f]}", ctx)).toBe("core");
  });

  it("separates block tags and heightmaps from block NBT reads", () => {
    const ctx = context();
    expect(reason("execute if block ~ ~ ~ #minecraft:beds run say x", ctx)).toBe("blockRead");
    expect(reason("execute unless block ~ ~ ~ #air run say x", ctx)).toBe("blockRead");
    expect(reason("execute positioned over motion_blocking run say x", ctx)).toBe("blockRead");
    expect(reason("execute if data block ~ ~ ~ front_text run say x", ctx)).toBe("blockNbt");
    // Container items are stage 1 work of their own (#889).
    expect(reason("execute if data block ~ ~ ~ Items[0] run say x", ctx)).toBe("host");
    expect(reason("execute if data block ~ ~ ~ Items[0].components.\"minecraft:lore\" run say x", ctx)).toBe("containerNbt");
    expect(reason("data merge block ~ ~ ~ {Items:[]}", ctx)).toBe("core");
    expect(runtimeReasons.containerNbt[2]).toBe(889);
  });

  it("separates scoreboard criteria, numberformat, display text and wildcards", () => {
    const ctx = context();
    expect(reason("scoreboard objectives add walk minecraft.custom:minecraft.walk_one_cm", ctx)).toBe("scoreObjective");
    expect(reason("scoreboard objectives add hp health", ctx)).toBe("scoreObjective");
    expect(reason("scoreboard objectives modify side numberformat blank", ctx)).toBe("scoreObjective");
    expect(reason("scoreboard objectives add side dummy {\"text\":\"x\",\"color\":\"gold\"}", ctx)).toBe("scoreDisplay");
    expect(reason("scoreboard objectives modify side displayname {\"text\":\"x\",\"color\":\"gold\",\"bold\":true}", ctx)).toBe("scoreDisplay");
    expect(reason("scoreboard players reset * obj", ctx)).toBe("scoreWildcard");
    expect(reason("scoreboard players operation * obj += #a obj", ctx)).toBe("scoreWildcard");
    // Forms #385/#386 implemented stay handled.
    for (const source of ["scoreboard objectives add a dummy", "scoreboard objectives add d deathCount", "scoreboard objectives add t trigger \"x\""]) {
      expect(reason(source, ctx), source).toBe("core");
    }
  });

  it("names an owner for macros instead of an unsupported-work issue", () => {
    expect(typeof runtimeReasons.macro[2]).toBe("string");
    for (const [name, [, stage, owner]] of Object.entries(runtimeReasons)) {
      if (typeof owner === "number" && owner) expect(stage, name).toBeGreaterThan(0);
    }
  });
});
