// #961: the arithmetic and messages of `attribute` on Java 26.3, the modifiers of effects and equipment, and what a
// player killed keeps. The defaults and ranges of every type are measured by packages/bridge/src/java-attributes.servers.test.ts.
// JE2BE_ATTRIBUTE_RESULTS=1 rewrites results.java.json.
import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { JavaServer } from "@je2be/bridge";
import { loadScenarioDatapack, startScenarioJava } from "../../packages/bridge/src/scenario/datapack.ts";

const resultsFile = new URL("./results.java.json", import.meta.url);
const pack = {functions: {"probe:none": ["say none"]}};

it("records the arithmetic of attribute and what the game adds to it", async () => {
  const java = await startScenarioJava(pack, undefined, options => JavaServer.startCarpet(options));
  const results: Record<string, any> = {};
  try {
    await loadScenarioDatapack(java, pack, []);
    const run = async (command: string) => (await java.exec(command)).trim();
    await run("gamerule spawn_mobs false");
    await java.spawnFakePlayer("Probe", [20.5, -59, 20.5]);
    // Every message as RCON shows it.
    const log = async (...commands: string[]) => { const rows: string[] = []; for (const command of commands) rows.push(`${command} => ${await run(command)}`); return rows; };
    await run("summon cow 8.5 -59 8.5 {Tags:[\"c\"],NoAI:1b,PersistenceRequired:1b}");
    const c = "@e[tag=c,limit=1]";
    results.messages = await log(
      `attribute ${c} max_health get`, `attribute ${c} max_health base set 12.7`, `attribute ${c} max_health get 10`, `attribute ${c} max_health get -0.33`, `attribute ${c} max_health base get 1e300`,
      `attribute ${c} max_health modifier add a:b 2 add_value`, `attribute ${c} max_health modifier add a:b 3 add_value`, `attribute ${c} max_health modifier add a:b 3 add_multiplied_total`,
      `attribute ${c} max_health modifier add a:c 0.5 add_multiplied_base`, `attribute ${c} max_health modifier add a:d 0.5 add_multiplied_total`, `attribute ${c} max_health modifier add a:e 0.5 add_multiplied_total`,
      `attribute ${c} max_health modifier add a:f 0.25 add_multiplied_base`, `attribute ${c} max_health get`, `attribute ${c} max_health modifier value get a:c 100`, `attribute ${c} max_health modifier value get a:none`,
      `attribute ${c} max_health modifier remove a:c`, `attribute ${c} max_health modifier remove a:c`, `attribute ${c} max_health base reset`, `attribute ${c} max_health base reset`, `attribute ${c} max_health get`,
      `attribute ${c} movement_speed modifier add a:b 1 add_value`, `attribute ${c} movement_speed get 1000`, `attribute ${c} luck get`, `attribute ${c} luck base reset`, `attribute ${c} luck base set 1`, `attribute ${c} luck modifier add a:b 1 add_value`,
      "attribute @e[tag=none,limit=1] luck get", `attribute ${c} max_health base set -5`, `attribute ${c} max_health base get`, `attribute ${c} max_health get`,
      `data get entity ${c} Health`, `attribute ${c} max_health base set 100`, `data get entity ${c} Health`,
      "summon item 8.5 -59 8.5 {Tags:[\"i\"],Item:{id:\"stone\",count:1}}", "attribute @e[tag=i,limit=1] max_health get",
    );
    const health = "data get entity Probe Health";
    results.effects = await log("effect give Probe speed 100 1", "attribute Probe movement_speed get 1000000", "attribute Probe movement_speed base get", "attribute Probe movement_speed modifier value get effect.speed 1000",
      "effect give Probe slowness 100 2", "attribute Probe movement_speed get 1000000", "effect give Probe health_boost 100 1", "attribute Probe max_health get", "effect give Probe strength 100 1", "attribute Probe attack_damage get", "effect give Probe weakness 100 0", "attribute Probe attack_damage get",
      "effect give Probe haste 100 1", "attribute Probe attack_speed get 1000", "effect give Probe mining_fatigue 100 1", "attribute Probe attack_speed get 1000", "effect give Probe luck 100 1", "attribute Probe luck get", "effect give Probe unluck 100 0", "attribute Probe luck get", "effect give Probe jump_boost 100 1", "attribute Probe safe_fall_distance get",
      "effect give Probe absorption 100 1", "attribute Probe max_absorption get", "effect give Probe invisibility 100 0", "attribute Probe waypoint_transmit_range get 0.001", "effect clear Probe", "attribute Probe max_health get",
      "item replace entity Probe armor.chest with diamond_chestplate", "item replace entity Probe weapon.mainhand with diamond_sword");
    await new Promise(resolve => setTimeout(resolve, 500));
    results.equipment = await log("attribute Probe armor get", "attribute Probe armor_toughness get", "attribute Probe attack_damage get", "attribute Probe attack_speed get 1000", "attribute Probe attack_damage modifier value get base_attack_damage", "attribute Probe armor base get", "gamemode creative Probe", "attribute Probe block_interaction_range get 10", "attribute Probe entity_interaction_range get 10", "gamemode survival Probe", "attribute Probe block_interaction_range get 10");
    // Death: base values, modifiers and health.
    results.death = await log("attribute Probe max_health base set 34", "attribute Probe max_health modifier add a:b 6 add_value", "attribute Probe movement_speed base set 0.2", "attribute Probe movement_speed modifier add a:b 0.1 add_value", health, "kill Probe");
    await new Promise(resolve => setTimeout(resolve, 2500));
    results.afterDeath = await log("list", "player Probe spawn at 20.5 -59 20.5", "attribute Probe max_health base get", "attribute Probe max_health get", "attribute Probe movement_speed base get 1000", "attribute Probe movement_speed get 1000", health);
  } finally { await java.stop(); }
  if (process.env.JE2BE_ATTRIBUTE_RESULTS) writeFileSync(resultsFile, JSON.stringify(results, null, 1) + "\n");
  const recorded = JSON.parse(readFileSync(resultsFile, "utf8"));
  for (const key of ["messages", "effects", "equipment"]) expect(results[key], key).toEqual(recorded[key]);
}, 600_000);
