// What attributes changed by converted functions do in BDS (#961). The scenarios datapack/attribute* compare values, health
// and falls with Java; this checks what those cannot reach: speed, hits, armor and reach, with a simulated player.
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths } from "@je2be/bridge";
import { writeInitPack } from "@je2be/converter";
import { CommandParser, serializeCommandIR, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { createSimulatedPlayerPack, spawnSimulatedPlayers } from "../../bridge/src/simulated-player.ts";
import { jsonLines, waitBedrockTicks } from "../../bridge/src/poc-kit.ts";

const player = "AttributeProbe";
const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const line = (source: string) => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(parsed.error.message);
  return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(source, parsed.nodes)});
};
const cow = "@e[type=cow,limit=1]";
const functions: Record<string, string[]> = {
  "slow": [`attribute ${player} movement_speed base set 0.05`], "stop": [`attribute ${player} movement_speed base set 0`], "fast": [`attribute ${player} movement_speed modifier add a:b 1 add_multiplied_base`, `attribute ${player} movement_speed base reset`],
  "speed_reset": [`attribute ${player} movement_speed modifier remove a:b`],
  "strong": [`attribute ${player} attack_damage base set 5`], "harmless": [`attribute ${player} attack_damage base set 0`], "attack_reset": [`attribute ${player} attack_damage base reset`],
  "armored": [`attribute ${cow} armor base set 20`, `attribute ${cow} armor_toughness base set 8`], "bare": [`attribute ${cow} armor base reset`, `attribute ${cow} armor_toughness base reset`],
  "no_reach": [`attribute ${player} entity_interaction_range base set 0`], "reach_reset": [`attribute ${player} entity_interaction_range base reset`],
  "boost": [`attribute ${player} max_health base set 30`], "fill": [`effect give ${player} instant_health 1 5`], "boost_reset": [`attribute ${player} max_health base reset`],
  "tag": [`attribute ${cow} name_tag_distance base set 7`],
};
const probe = `
const row = (step, data) => console.warn("ATTRIBUTE_PROBE " + JSON.stringify({step, ...data}));
const thousandth = n => Math.round(n * 1000) / 1000;
system.afterEvents.scriptEventReceive.subscribe(async ({id, message: step}) => {
  if (id !== "je2be:probe") return;
  const player = players.get(${JSON.stringify(player)});
  const speed = () => thousandth(player.getComponent("minecraft:movement").currentValue);
  const health = () => { const h = player.getComponent("minecraft:health"); return [h.effectiveMax, thousandth(h.currentValue)]; };
  const cow = () => player.dimension.getEntities({type: "minecraft:cow"})[0];
  try {
    if (step === "speed") {
      player.teleport({x: 8.5, y: -60, z: 2.5}, {rotation: {x: 0, y: 0}});
      const plain = speed();
      player.addEffect("speed", 100, {amplifier: 1}); await system.waitTicks(3);
      const effect = speed();
      player.removeEffect("speed"); await system.waitTicks(3);
      const cleared = speed();
      player.isSprinting = true; await system.waitTicks(3);
      const sprint = speed();
      player.isSprinting = false; await system.waitTicks(3);
      player.moveRelative(0, 1); await system.waitTicks(20);
      const from = player.location.z; await system.waitTicks(20);
      const walked = thousandth(player.location.z - from);
      player.stopMoving();
      row(step, {plain, effect, cleared, sprint, walked});
    } else if (step === "hit") {
      const target = cow(), h = target.getComponent("minecraft:health");
      player.teleport({x: 24.5, y: -60, z: 23}, {rotation: {x: 0, y: 0}});
      h.resetToMaxValue(); await system.waitTicks(15);
      const before = h.currentValue;
      player.attackEntity(target); await system.waitTicks(3);
      row(step, {lost: thousandth(before - h.currentValue)});
    } else if (step === "health") {
      row(step, {health: health()});
    } else if (step === "clear") {
      player.dimension.runCommand("effect ${player} clear");
      const cut = health(); await system.waitTicks(3);
      row(step, {cut, health: health()});
    } else row(step, {distance: cow().nameplateRenderDistance});
  } catch (error) { row(step, {error: String(error)}); }
});
`;

it("applies speed, hits, armor, reach and health to Bedrock entities", async () => {
  const dir = mkdtempSync(join(paths.servers, "attributes-"));
  const players = createSimulatedPlayerPack([player], true);
  appendFileSync(join(players, "scripts/main.js"), probe);
  try {
    writeInitPack(dir, {datapacks: {schemaVersion: 1, packs: [{
      functions: Object.fromEntries(Object.entries(functions).flatMap(([id, lines]) => [[`t:${id}`, [line(`schedule function t:${id}_run 1t`)]], [`t:${id}_run`, lines.map(line)]])), tags: {},
    }]}});
    const bds = await BedrockServer.start({behaviorPacks: [join(dir, "behavior_packs/je2be_init"), players], betaApis: true});
    try {
      await spawnSimulatedPlayers(bds, [player], true);
      const exec = async (command: string) => expect(await bds.exec(command), command).toMatchObject({ok: true});
      const run = async (id: string) => { await exec(`je2be:run t:${id} 0 0 0 0 0 1 overworld`); await waitBedrockTicks(bds, 5); };
      const measure = async (step: string) => {
        const from = bds.log.length;
        bds.console(`scriptevent je2be:probe ${step}`);
        await bds.waitForLog(text => text.includes(`ATTRIBUTE_PROBE {"step":"${step}"`) && bds.log.indexOf(text, from) >= 0, 10_000, step);
        return jsonLines(bds.log, "ATTRIBUTE_PROBE", from)[0]!;
      };
      for (const command of ["gamerule domobspawning false", "gamerule naturalregeneration false", "gamerule domobloot false", "summon cow 24.5 -60 24.5", "effect @e[type=cow] slowness infinite 100 true"]) await exec(command);

      // Java: 0.05 is half of the usual speed; the effect and the sprint multiply it.
      const usual = await measure("speed");
      expect(usual).toMatchObject({plain: 0.1, effect: 0.14, cleared: 0.1, sprint: 0.13});
      await run("slow");
      const slow = await measure("speed");
      expect(slow).toMatchObject({plain: 0.05, effect: 0.07, cleared: 0.05, sprint: 0.065});
      expect((slow.walked as number) / (usual.walked as number)).toBeCloseTo(0.5, 1);
      await run("stop");
      expect(await measure("speed")).toMatchObject({plain: 0, effect: 0, cleared: 0, sprint: 0, walked: 0});
      await run("fast");
      expect(await measure("speed")).toMatchObject({plain: 0.2, effect: 0.28, cleared: 0.2, sprint: 0.26});
      await run("speed_reset");
      expect(await measure("speed")).toMatchObject({plain: 0.1, cleared: 0.1});

      const hit = async () => (await measure("hit")).lost;
      expect(await hit()).toBe(1);
      await run("strong");
      expect(await hit()).toBe(5);
      await run("armored");
      // 5 × (1 − (20 − 5 / 4) / 25)
      expect(await hit()).toBeCloseTo(1.25, 2);
      await run("attack_reset");
      expect(await hit()).toBeCloseTo(0.21, 2);
      await run("bare");
      expect(await hit()).toBe(1);
      await run("harmless");
      expect(await hit()).toBe(0);
      await run("attack_reset");
      await run("no_reach");
      expect(await hit()).toBe(0);
      await run("reach_reset");
      expect(await hit()).toBe(1);

      await run("boost");
      expect((await measure("health")).health).toEqual([32, 20]);
      await run("fill");
      expect((await measure("health")).health).toEqual([32, 30]);
      // `effect clear` takes the boost and cuts the health; both come back.
      expect(await measure("clear")).toMatchObject({cut: [20, 20], health: [32, 30]});
      await run("boost_reset");
      expect((await measure("health")).health).toEqual([20, 20]);

      await run("tag");
      expect((await measure("tag")).distance).toBe(7);
      expect(bds.log.filter(text => /tick stopped|attributes of/.test(text))).toEqual([]);
    } finally { await bds.stop(); }
  } finally {
    rmSync(dir, {recursive: true, force: true});
    rmSync(players, {recursive: true, force: true});
  }
}, 180_000);
