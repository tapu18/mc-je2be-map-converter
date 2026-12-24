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
      "summon small_fireball ~ ~1 ~ {Tags:[a,b]}",
      "summon illusioner ~ ~ ~",
      "summon painting ~ ~ ~ {variant:\"demo:own\"}", "execute summon illusioner run say x",
    ]) expect(reason(source, ctx), source).toBe("summonType");
    // A frame is a block with an entity (#1222).
    for (const source of ["summon item_frame ~ ~ ~ {Facing:1b}", "tp @e[type=item_frame] ~ ~ ~"]) expect(["core", "host"], source).toContain(reason(source, ctx));
    // A summonable type with Tags and Rotation stays in the runtime (#459).
    expect(reason("summon pig ~ ~ ~ {Tags:[a],Rotation:[90f,0f]}", ctx)).toBe("core");
    // The runtime creates these another way (#964).
    for (const source of ["summon area_effect_cloud ~ ~ ~ {Tags:[a]}", "summon painting ~ ~ ~", "summon trident ~ ~ ~ {Motion:[0d,1d,0d]}",
      "summon shulker_bullet ~ ~ ~", "summon fireball ~ ~1 ~ {Tags:[a,b]}", "summon falling_block ~ ~ ~ {Time:1}", "summon oak_boat 1 2 3 {Rotation:[180f,0f],Tags:[a]}"]) expect(reason(source, ctx), source).toBe("core");
    expect(reason("summon birch_boat ~ ~ ~", ctx)).toBe("host");
    // This context maps no item.
    expect(reason("summon item ~ ~ ~ {Item:{id:\"minecraft:stone\",count:1}}", ctx)).toBe("item");
  });

  it("separates heightmaps from block NBT reads and evaluates block tags (#1275)", () => {
    const ctx = context();
    expect(reason("execute if block ~ ~ ~ #minecraft:beds run say x", ctx)).toBe("host");
    expect(reason("execute unless block ~ ~ ~ #air run say x", ctx)).toBe("host");
    expect(reason("execute positioned over motion_blocking run say x", ctx)).toBe("blockRead");
    expect(reason("execute if data block ~ ~ ~ front_text run say x", ctx)).toBe("blockNbt");
    // Container items keep a reason of their own (#889, #1059).
    expect(reason("execute if data block ~ ~ ~ Items[0] run say x", ctx)).toBe("host");
    expect(reason("execute if data block ~ ~ ~ Items[0].components.\"minecraft:lore\" run say x", ctx)).toBe("containerNbt");
    expect(reason("data merge block ~ ~ ~ {Items:[]}", ctx)).toBe("core");
  });

  it("evaluates entity lifetimes and carried items in selectors (#892, #893, #970)", () => {
    const ctx = context();
    for (const source of ["data modify entity @s Age set value 0", "data merge entity @s {Age:0s}", "execute if data entity @s Age run say x", "kill @e[type=item,nbt={Age:3000s}]"]) {
      expect(["core", "host"], source).toContain(reason(source, ctx));
    }
    expect(reason("execute if entity @a[nbt={Inventory:[{id:\"minecraft:stone\"}]}] run say x", ctx)).toBe("host");
    for (const source of ["data modify entity @s NoAI set value 1b", "data get entity @s Offers"]) expect(reason(source, ctx), source).toBe("entityNbt");
    for (const source of [
      "data merge entity @e[type=mannequin,limit=1] {pose:\"crouching\"}", "summon mannequin ~ ~ ~", "execute summon mannequin run say x", "execute store result score @s hp run data get entity @s Health 100", "execute store result entity @s Health float 1 run data get entity @s Health",
      "data modify entity @s Owner set from entity @p UUID", "execute unless data entity @s Thrower run say x", "data merge entity @s {PickupDelay:0s,Invulnerable:1b}",
    ]) expect(["core", "host"], source).toContain(reason(source, ctx));
  });

  it("separates scoreboard criteria, numberformat, and display text", () => {
    const ctx = context();
    expect(reason("scoreboard objectives add walk minecraft.custom:minecraft.walk_one_cm", ctx)).toBe("scoreObjective");
    expect(reason("scoreboard objectives add hp health", ctx)).toBe("scoreObjective");
    expect(reason("scoreboard objectives modify side numberformat blank", ctx)).toBe("scoreObjective");
    expect(reason("scoreboard objectives add side dummy {\"text\":\"x\",\"color\":\"gold\"}", ctx)).toBe("scoreDisplay");
    expect(reason("scoreboard objectives modify side displayname {\"text\":\"x\",\"color\":\"gold\",\"bold\":true}", ctx)).toBe("scoreDisplay");
    // Forms #385/#386 implemented stay handled.
    for (const source of ["scoreboard objectives add a dummy", "scoreboard objectives add d deathCount", "scoreboard objectives add t trigger \"x\"",
      "scoreboard players reset * obj", "scoreboard players operation * obj += #a obj", "scoreboard players operation #a obj > * obj"]) {
      expect(reason(source, ctx), source).toBe("core");
    }
  });

  it("gives commands and steps of other issues reasons of their own (#900)", () => {
    const ctx = context();
    for (const [source, expected] of [
      ["random value 1..3 a:b", "native"],
      ["damage @s 1 a:b", "damageType"],
      ["execute summon illusioner run say x", "summonType"],
      ["execute in a:b run say x", "dimension"], ["team add a", "native"],
    ] as const) {
      expect(reason(source, ctx), source).toBe(expected);
      expect(runtimeReasons[expected][1], expected).toBe(2);
    }
  });

  it("runs bossbar and its stores in the runtime (#949)", () => {
    const ctx = context();
    for (const source of ["bossbar list", "bossbar add a:b \"x\"", "bossbar set a:b players @a", "bossbar get a:b max", "execute store result bossbar a:b value run bossbar list"]) {
      expect(reason(source, ctx), source).toBe("core");
    }
    expect(reason('bossbar add a:b {"nbt":"Brain","entity":"@s"}', ctx)).toBe("native");
  });

  it("runs every attribute form in the runtime (#961)", () => {
    const ctx = context();
    for (const form of ["get", "get 10", "base get", "base get 10", "base set 5", "base reset", "modifier add a:b 1 add_value", "modifier add a:b 1 add_multiplied_base", "modifier add a:b 1 add_multiplied_total",
      "modifier remove a:b", "modifier value get a:b", "modifier value get a:b 10"]) {
      expect(reason(`attribute @s scale ${form}`, ctx), form).toBe("core");
    }
  });

  it("runs spectate in the runtime (#1137)", () => {
    const ctx = context();
    for (const source of ["spectate", "spectate @e[tag=cam,limit=1]", "execute as @a run spectate @n[tag=end] @s", "execute if entity @s[gamemode=spectator] run spectate"]) {
      expect(reason(source, ctx), source).toBe("core");
    }
  });

  it("runs experience and xp in the runtime (#550)", () => {
    const ctx = context();
    for (const source of ["xp set @s 5 levels", "experience set @a 3 points", "experience add @s -20 points", "xp add @p 10",
      "execute store result score @s x run experience query @s levels", "execute as @a run xp query @s points"]) {
      expect(reason(source, ctx), source).toBe("core");
    }
  });

  it("runs Java's own damage types in the runtime (#962)", () => {
    const ctx = context();
    for (const source of ["damage @s 0.5", "damage @s 4.5 minecraft:out_of_world", "damage @e[tag=a,limit=1] 1 explosion at ~ ~ ~", "damage @s 6 arrow by @n[type=arrow] from @p", "execute as @a run damage @s 2 lava"]) {
      expect(reason(source, ctx), source).toBe("core");
    }
  });

  it("handles rotate, random selection and eyes, and tells teams from lines BE has no form for (#948)", () => {
    const ctx = context();
    for (const source of [
      "rotate @s 0 -90", "rotate @s facing entity @p eyes", "tp @s ~ ~ ~ facing entity @p eyes", "tp @s ~ ~ ~ facing entity @p[nbt={OnGround:1b}] feet",
      "tag @e[sort=random,limit=1] add a", "tp @s @e[sort=random,limit=1]", "tellraw @a[sort=random,limit=1] \"a\"",
    ]) expect(reason(source, ctx), source).toBe("core");
    for (const source of ["tag @s[team=a] add b", "tp @a[team=!a] ~ ~ ~", "tellraw @a[team=a] \"a\""]) expect(reason(source, ctx), source).toBe("nativeTeam");
    for (const source of ["tp @e[type=illusioner] ~ ~ ~", "tellraw @s {\"keybind\":\"key.chat\"}"]) expect(reason(source, ctx), source).toBe("nativeNoForm");
  });

  it("counts clones and hollow fills beyond Bedrock's volume limit as unsupported when the corners show it (#1016)", () => {
    const ctx = {...context(), mappings: new MappingLookup({schemaVersion: 1, source: {repository: "fixture", revision: "fixture", javaVersion: "test", bedrockVersion: "test", sha256: {}},
      blocks: [{java: {id: "minecraft:stone", states: {}}, bedrock: {id: "minecraft:stone", states: {}}}], items: []})};
    // 32 × 32 × 32 is exactly the limit.
    expect(reason("fill 0 0 0 31 31 31 stone", ctx)).toBe("host");
    for (const source of ["fill 0 0 0 31 31 32 stone", "fill ~-20 ~ ~-20 ~20 ~20 ~20 stone"]) expect(reason(source, ctx), source).toBe("host");
    for (const source of ["fill 0 0 0 31 31 32 stone hollow", "fill 31 31 32 0 0 0 stone outline", "clone 0 0 0 31 31 32 100 0 0"]) expect(reason(source, ctx), source).toBe("blockVolume");
    // The size is known only at run time.
    expect(reason("fill 0 0 0 ~ ~ ~ stone", ctx)).toBe("host");
  });

  it("resolves can_break and can_place_on blocks before judging item commands, as the converter does (#1175)", () => {
    const ctx = {...context(), mappings: new MappingLookup({schemaVersion: 1, source: {repository: "fixture", revision: "fixture", javaVersion: "test", bedrockVersion: "test", sha256: {}},
      blocks: [{java: {id: "minecraft:stone", states: {}}, bedrock: {id: "minecraft:stone", states: {}}}],
      items: [{javaId: "minecraft:diamond_pickaxe", bedrockId: "minecraft:diamond_pickaxe"}]})};
    for (const source of [
      "give @s diamond_pickaxe[can_break={blocks:\"stone\"}]", "give @s diamond_pickaxe[can_place_on={blocks:\"stone\"}]",
      "item replace entity @s weapon.mainhand with diamond_pickaxe[can_break={blocks:\"stone\"}]",
    ]) expect(reason(source, ctx), source).toBe("core");
  });

  it("names an owner for macros instead of an unsupported-work issue", () => {
    expect(typeof runtimeReasons.macro[2]).toBe("string");
    for (const [name, [, stage, owner]] of Object.entries(runtimeReasons)) {
      if (typeof owner === "number" && owner) expect(stage, name).toBeGreaterThan(0);
    }
  });
});
