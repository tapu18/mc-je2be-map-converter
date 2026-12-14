import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { gameRuleByJavaName, readBedrockLevelDat } from "@je2be/core";
import { collectInitialGameRules, collectWarnings, convertWorld, DEFAULT_CHUNKER_FORMAT, JavaWorld, javaGrammarSources, renderMarkdownReport, setupJavaGrammar } from "@je2be/converter";
import { BedrockServer } from "./bedrock.ts";
import { JavaServer } from "./java.ts";
import { paths } from "./paths.ts";

const config = JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8")) as { chunker: { version: string } };
const chunker = join(paths.servers, "tools", `chunker-cli-${config.chunker.version}.jar`);

const rules = [
  ["fall_damage", "fallDamage", "fallDamage", false],
  ["spawn_phantoms", "doInsomnia", "doInsomnia", false],
  ["immediate_respawn", "doImmediateRespawn", "doImmediateRespawn", true],
  ["pvp", "pvp", "pvp", false],
  ["keep_inventory", "keepInventory", "keepInventory", true],
  ["advance_time", "doDaylightCycle", "doDaylightCycle", false],
  ["advance_weather", "doWeatherCycle", "doWeatherCycle", false],
  ["spawn_mobs", "doMobSpawning", "doMobSpawning", false],
  ["command_block_output", "commandBlockOutput", "commandBlockOutput", false],
  ["drowning_damage", "drowningDamage", "drowningDamage", false],
  ["fire_damage", "fireDamage", "fireDamage", false],
  ["freeze_damage", "freezeDamage", "freezeDamage", false],
  ["random_tick_speed", "randomTickSpeed", "randomTickSpeed", 7],
  ["locator_bar", "locatorBar", "playerWaypoints", false],
  ["command_blocks_work", "commandBlocksEnabled", "commandBlocksEnabled", false],
  ["tnt_explodes", "tntExplodes", "tntExplodes", false],
] as const;

// Java 1.21.11 replaced the doFireTick switch with a radius, where 0 stops the fire (#865).
const fireRule = (legacy: boolean) => legacy ? ["doFireTick", "false"] as const : ["minecraft:fire_spread_radius_around_player", 0] as const;

const chunkerValues = {
  fallDamage: 1, doInsomnia: 1, doImmediateRespawn: 0, pvp: undefined,
  keepInventory: 1, doDaylightCycle: 0, doWeatherCycle: 0, doMobSpawning: 0,
  commandBlockOutput: 0, drowningDamage: 1, fireDamage: 1, freezeDamage: undefined,
  randomTickSpeed: 7, playerWaypoints: undefined, commandBlocksEnabled: 1, tntExplodes: 1, doFireTick: 0,
};

it.each([
  { version: "26.3", source: "data/minecraft/game_rules.dat", legacy: false },
  { version: "1.21.11", source: "level.dat Data.game_rules", legacy: false },
  { version: "1.21.10", source: "level.dat Data.GameRules", legacy: true },
])("converts saved rules from Java $version and retains them after BDS restart", async ({ version, source, legacy }) => {
  const work = mkdtempSync(join(tmpdir(), "je2be-game-rules-"));
  try {
    const runtime = version === "26.3" ? undefined : await setupJavaGrammar(javaGrammarSources().find(entry => entry.version === version)!);
    const java = await JavaServer.start({ ...(runtime && { runtime }), forceload: [0, 0, 0, 0] });
    const world = new JavaWorld(java.worldDirectory);
    const unsupportedRule = legacy ? "maxEntityCramming" : "minecraft:max_entity_cramming";
    try {
      await java.dump({});
      const defaults = world.gameRules();
      expect(defaults?.source).toBe(source);
      for (const [name, tag] of defaults!.entries) {
        const rule = gameRuleByJavaName(name)?.rule;
        expect(rule, name).toBeDefined();
        if (!rule || rule.bedrock) continue;
        const value = legacy ? rule.legacyDefault : rule.javaDefault;
        expect(tag.value, name).toBe(legacy ? String(value) : typeof value === "boolean" ? Number(value) : value);
      }
      for (const [modernName, oldName, , value] of rules) {
        const name = legacy ? oldName : `minecraft:${modernName}`;
        expect(await java.exec(`gamerule ${name} ${value}`), name).toContain(String(value));
      }
      const [fireName, fireValue] = fireRule(legacy);
      expect(await java.exec(`gamerule ${fireName} ${fireValue}`), fireName).toContain(String(fireValue));
      expect(await java.exec(`gamerule ${unsupportedRule} 9`)).toContain("9");
    } finally {
      await java.stop();
    }
    const saved = world.gameRules()!.entries;
    for (const [modernName, oldName, , value] of rules) {
      const name = legacy ? oldName : `minecraft:${modernName}`;
      expect(saved.get(name)?.value, name).toBe(legacy ? String(value) : Number(value));
    }
    const [fireName, fireValue] = fireRule(legacy);
    expect(saved.get(fireName)?.value, fireName).toBe(fireValue);
    const raw = join(work, "chunker");
    execFileSync(paths.java, ["-jar", chunker, "-i", java.worldDirectory, "-f", DEFAULT_CHUNKER_FORMAT, "-o", raw], {
      stdio: "pipe", timeout: 600_000,
    });
    const rawLevel = readBedrockLevelDat(readFileSync(join(raw, "level.dat"))).root.tag.value;
    for (const [name, value] of Object.entries(chunkerValues)) {
      expect(rawLevel.get(name.toLowerCase())?.value, name).toBe(value);
    }

    const out = join(work, "converted");
    const report = convertWorld(java.worldDirectory, out, { java: paths.java, chunkerJar: chunker });
    expect(report.gameRules).toMatchObject({ source, issues: [{ name: unsupportedRule, value: 9, code: "GAME_RULE_UNSUPPORTED", severity: "caution" }], covered: [] });
    const warnings = collectWarnings(report);
    expect(warnings).toMatchObject([{ area: "game_rule", severity: "caution", code: "GAME_RULE_UNSUPPORTED", where: source, what: `${unsupportedRule} = 9` }]);
    expect(renderMarkdownReport(report, warnings, {
      converterVersion: "test", chunkerVersion: config.chunker.version, mappingJavaVersion: "26.3",
    })).toContain("GAME_RULE_UNSUPPORTED");

    const checkRules = async (bds: BedrockServer) => {
      const start = bds.log.length;
      bds.console("gamerule");
      const line = await bds.waitForLog(log => bds.log.indexOf(log, start) >= start && log.includes("commandBlockOutput = ") && log.includes(", "), 5000, "gamerule");
      const values = new Map([...line.matchAll(/(\w+) = ([^,]+)/g)].map(([, name, value]) => [name!.toLowerCase(), value]));
      for (const [, , name, value] of rules) {
        const expected = name === "playerWaypoints" ? "off" : String(value);
        expect(values.get(name.toLowerCase()), name).toBe(expected);
      }
      expect(values.get("dofiretick")).toBe("false");
    };
    let bds = await BedrockServer.start({ world: out, worldSettings: "preserve", tickingArea: false });
    try {
      await checkRules(bds);
      bds = await bds.restart();
      await checkRules(bds);
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

it("reads spawnChunkRadius of Java 1.21.8 and reports only a changed value", async () => {
  const runtime = await setupJavaGrammar(javaGrammarSources().find(entry => entry.version === "1.21.8")!);
  const java = await JavaServer.start({ runtime, forceload: [0, 0, 0, 0] });
  const world = new JavaWorld(java.worldDirectory);
  try {
    await java.dump({});
    expect(world.gameRules()!.entries.get("spawnChunkRadius")?.value).toBe("2");
    expect(collectInitialGameRules(world).report!.issues).toEqual([]);
    expect(await java.exec("gamerule spawnChunkRadius 0")).toContain("0");
  } finally { await java.stop(); }
  expect(collectInitialGameRules(world).report!.issues).toMatchObject([{ name: "spawnChunkRadius", value: 0, code: "GAME_RULE_UNSUPPORTED", severity: "caution" }]);
});
