import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BedrockServer } from "@je2be/bridge";
import { createSimulatedPlayerPack, spawnSimulatedPlayers } from "../../bridge/src/simulated-player.ts";
import { writeInitPack } from "@je2be/converter";
import { expect, it } from "vitest";
import { jsonLines, waitForLog } from "../../bridge/src/poc-kit.ts";

// The host narrows `@e` enumeration with BE's entity query (#1281). Its result must equal the runtime's own check of the
// same tags and type on the whole enumeration, including the order, for tags that differ only in case or use symbols.
// A player query in BE returns the players of every dimension, so the host keeps those of the queried one.
const tags = ["a", "A", "Mixed", "mixed", "a.b", "x-y_z+1", "名前", "0"];

it("narrows entity enumeration in BDS like the runtime's tag and player checks", async () => {
  const root = mkdtempSync(join(tmpdir(), "je2be-entity-hint-"));
  const players = createSimulatedPlayerPack(["Probe"]);
  try {
    writeInitPack(root);
    const pack = join(root, "behavior_packs", "je2be_init");
    const main = join(pack, "scripts", "main.js");
    renameSync(main, join(pack, "scripts", "runtime.js"));
    writeFileSync(main, `
import { system, world } from "@minecraft/server";
import { RuntimeSession } from "./runtime.js";
const tags = ${JSON.stringify(tags)};
system.afterEvents.scriptEventReceive.subscribe(({id}) => {
  if (id !== "je2be:entity_hint") return;
  try {
    const overworld = world.getDimension("overworld");
    const host = new RuntimeSession().state.host;
    // Spawn so that creation order differs from position order, with a different subset of tags on each.
    for (let i = 0; i < 40; i++) {
      const entity = overworld.spawnEntity(i % 3 ? "minecraft:armor_stand" : "minecraft:pig", {x: 5.5 + (i * 7) % 10, y: 100, z: 5.5 + (i * 3) % 10});
      tags.forEach((tag, bit) => { if ((i * 37 + 11) >> bit & 1) entity.addTag(tag); });
    }
    world.getPlayers()[0].addTag("a");
    const all = host.entities();
    const report = {total: all.length, players: all.filter(e => e.type === "minecraft:player").length, cases: []};
    const hints = [...tags.map(tag => ({tags: [tag], playersOnly: false})), {tags: ["a", "名前"], playersOnly: false},
      {tags: ["Mixed", "x-y_z+1", "0"], playersOnly: false}, {tags: ["absent"], playersOnly: false},
      {tags: [], playersOnly: true}, {tags: ["a"], playersOnly: true},
      {tags: ["Mixed"], playersOnly: false, without: ["mixed", "名前"]}, {tags: [], playersOnly: false, without: ["A"]}];
    for (const hint of hints) {
      const expected = all.filter(e => (!hint.playersOnly || e.type === "minecraft:player") && hint.tags.every(t => e.tags.includes(t)) && !hint.without?.some(t => e.tags.includes(t))).map(e => e.id);
      const narrowed = host.entities(hint).map(e => e.id);
      report.cases.push({hint, expected: expected.length, same: JSON.stringify(expected) === JSON.stringify(narrowed)});
    }
    console.warn("ENTITY_HINT " + JSON.stringify(report));
  } catch (error) {
    console.warn("ENTITY_HINT " + JSON.stringify({error: String(error), stack: error.stack}));
  }
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack, players], betaApis: true});
    try {
      await spawnSimulatedPlayers(bds, ["Probe"]);
      await bds.exec("gamerule doMobSpawning false");
      expect((await bds.exec("tickingarea add 0 100 0 15 100 15 entity_hint")).result?.successCount).toBe(1);
      await expect.poll(async () => (await bds.request<boolean>("loaded", {pos: [5, 100, 5], dimension: "overworld"})).result,
        {timeout: 30_000}).toBe(true);
      bds.console("scriptevent je2be:entity_hint");
      await waitForLog(bds.log, line => line.includes("ENTITY_HINT ")).catch(() => { throw Error(bds.log.join("\n")); });
      const [result] = jsonLines(bds.log, "ENTITY_HINT") as [{total: number; players: number; cases: {hint: unknown; expected: number; same: boolean}[]}];
      expect(result.total).toBeGreaterThanOrEqual(41);
      expect(result.players).toBe(1);
      expect(result.cases.slice(-4, -2).map(({expected}) => expected)).toEqual([1, 1]);
      for (const {hint, same} of result.cases) expect(same, JSON.stringify(hint)).toBe(true);
      // Each single tag selects a proper, non-empty subset, so a filter that ignored case or symbols would show.
      for (const {expected} of result.cases.slice(0, tags.length)) expect(expected).toBeGreaterThan(0);
      expect(result.cases.slice(0, tags.length).every(({expected}) => expected < result.total)).toBe(true);
    } finally { await bds.stop(); }
  } finally {
    rmSync(root, {recursive: true, force: true});
    rmSync(players, {recursive: true, force: true});
  }
});
