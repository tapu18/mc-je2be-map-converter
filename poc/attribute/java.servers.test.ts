// #961: the attributes Java 26.3 gives each entity type (base values, modifiers of a fresh spawn), their ranges, the
// exact arithmetic of `attribute`, and what death does to a player's attributes.
// JE2BE_ATTRIBUTE_RESULTS=1 rewrites results.java.json.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { JavaServer, paths } from "@je2be/bridge";
import { loadScenarioDatapack, startScenarioJava } from "../../packages/bridge/src/scenario/datapack.ts";

const resultsFile = new URL("./results.java.json", import.meta.url);
const registries = JSON.parse(readFileSync(join(paths.servers, "reports-26.3/reports/registries.json"), "utf8")) as Record<string, {entries: object}>;
const names = (registry: string) => Object.keys(registries[registry]!.entries).map(id => id.replace("minecraft:", "")).sort();
const attributes = names("minecraft:attribute");
const types = names("minecraft:entity_type").filter(type => type !== "player");
const SCALE = 1e6;
const read = attributes.flatMap(attribute => [
  `$execute store success storage probe:r has.$(type).${attribute} byte 1 run attribute @s ${attribute} base get`,
  `$execute store result storage probe:r base.$(type).${attribute} int 1 run attribute @s ${attribute} base get ${SCALE}`,
]);
const pack = {functions: {
  "probe:read": [...read, "$data modify storage probe:r spawned.$(type) append from entity @s attributes"],
  "probe:spawn": ["$execute positioned 8.5 -50 8.5 summon $(type) run function probe:read {type:\"$(type)\"}", "kill @e[type=!player]"],
  "probe:player": ["execute as Probe run function probe:read {type:\"player\"}"],
}};
const value = (text: string) => Number(/is (-?[\d.E-]+)$/.exec(text)?.[1] ?? NaN);

it("records the attributes of every entity type, their ranges and arithmetic", async () => {
  const java = await startScenarioJava(pack, undefined, options => JavaServer.startCarpet(options));
  const results: Record<string, any> = {};
  try {
    await loadScenarioDatapack(java, pack, []);
    const run = async (command: string) => (await java.exec(command)).trim();
    await run("gamerule spawn_mobs false");
    await java.spawnFakePlayer("Probe", [20.5, -59, 20.5]);
    await run("function probe:player");
    for (let i = 0; i < 5; i++) for (const type of types) await run(`function probe:spawn {type:"${type}"}`);
    const saved = (await java.dump({storage: ["probe:r"]})).storage!["probe:r"] as any;
    const plain = JSON.parse(JSON.stringify(saved)) as {has: Record<string, Record<string, number>>; base: Record<string, Record<string, number>>; spawned: Record<string, any[][]>};
    // The base of a fresh spawn, truncated to six decimals.
    results.spawned = Object.fromEntries(Object.entries(plain.has).filter(([, has]) => Object.values(has).some(Boolean)).sort(([a], [b]) => a.localeCompare(b))
      .map(([type, has]) => [type, Object.fromEntries(attributes.filter(id => has[id]).map(id => [id, plain.base[type]![id]! / SCALE]))]));
    // The defaults that `base reset` restores, as exact doubles.
    results.types = {};
    for (const [type, bases] of Object.entries(results.spawned as Record<string, object>)) {
      const target = type === "player" ? "Probe" : "@e[tag=r,limit=1]";
      if (type !== "player") await run(`summon ${type} 8.5 -50 8.5 {Tags:["r"],NoAI:1b}`);
      const defaults: Record<string, number> = {};
      for (const id of Object.keys(bases)) defaults[id] = Number(/reset to default (.+)$/.exec(await run(`attribute ${target} ${id} base reset`))?.[1]);
      results.types[type] = defaults;
      if (type !== "player") await run("kill @e[type=!player]");
    }
    // Modifiers and bases that a fresh spawn draws at random differ between the spawns.
    results.random = Object.fromEntries(Object.entries(plain.spawned).flatMap(([type, spawns]) => {
      const ids = new Set(spawns.flatMap(list => (list ?? []).filter(a => new Set(spawns.map(s => (s ?? []).find(b => b.id === a.id)?.base)).size > 1).map(a => a.id)));
      const modifiers = new Set(spawns.flatMap(list => (list ?? []).flatMap(a => (a.modifiers ?? []).map((m: any) => `${a.id} ${m.id}`))));
      return ids.size || modifiers.size ? [[type, {bases: [...ids].sort(), modifiers: [...modifiers].sort()}]] : [];
    }).sort(([a], [b]) => (a as string).localeCompare(b as string)));

    results.ranges = {};
    for (const id of attributes) {
      const type = results.types.player[id] !== undefined ? "player" : Object.keys(results.types).find(type => results.types[type][id] !== undefined);
      if (!type) { results.ranges[id] = null; continue; }
      const target = type === "player" ? "Probe" : "@e[tag=r,limit=1]";
      if (type !== "player") await run(`summon ${type} 8.5 -59 8.5 {Tags:["r"],NoAI:1b}`);
      const range: number[] = [];
      for (const extreme of ["-1000000000", "1000000000"]) {
        await run(`attribute ${target} ${id} base set ${extreme}`);
        range.push(value(await run(`attribute ${target} ${id} get`)));
        if (extreme[0] === "1") expect(value(await run(`attribute ${target} ${id} base get`))).toBe(1e9);
      }
      results.ranges[id] = {of: type, range, reset: await run(`attribute ${target} ${id} base reset`)};
      if (type !== "player") await run("kill @e[tag=r]");
    }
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
  for (const key of ["types", "ranges", "messages", "effects", "equipment"]) expect(results[key], key).toEqual(recorded[key]);
}, 600_000);
