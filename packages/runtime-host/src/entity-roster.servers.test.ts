import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BedrockServer } from "@je2be/bridge";
import { writeInitPack } from "@je2be/converter";
import { expect, it } from "vitest";
import { jsonLines, waitForLog } from "../../bridge/src/poc-kit.ts";

// Inside a tick the host keeps its enumerations until something may have changed them (#1321). After each operation of one
// tick, the kept answer must equal that of a second session outside a tick, which enumerates every time.

it("shows spawns, tags, moves and removals of the same tick in the next enumeration in BDS", async () => {
  const root = mkdtempSync(join(tmpdir(), "je2be-entity-roster-"));
  try {
    writeInitPack(root);
    const pack = join(root, "behavior_packs", "je2be_init");
    const main = join(pack, "scripts", "main.js");
    renameSync(main, join(pack, "scripts", "runtime.js"));
    writeFileSync(main, `
import { system, world } from "@minecraft/server";
import { RuntimeSession } from "./runtime.js";
system.afterEvents.scriptEventReceive.subscribe(({id}) => {
  if (id !== "je2be:entity_roster") return;
  const session = new RuntimeSession();
  try {
    const overworld = world.getDimension("overworld");
    const host = session.state.host, fresh = new RuntimeSession().state.host;
    const context = {position: [8, 100, 8], rotation: [0, 0], anchor: "feet", dimension: "minecraft:overworld"};
    const run = command => session.rewriteHost.runCommand(command, context);
    const hints = [undefined, {tags: ["a"], playersOnly: false}, {tags: ["b"], playersOnly: false}, {tags: ["a", "b"], playersOnly: false},
      {tags: [], playersOnly: false, type: "minecraft:pig"}, {tags: [], playersOnly: true}];
    const list = (source, hint) => source.entities(hint).map(e => [e.id, e.dimension, e.position, e.tags]);
    for (let i = 0; i < 12; i++) {
      const entity = overworld.spawnEntity(i % 2 ? "minecraft:pig" : "minecraft:armor_stand", {x: 5.5 + (i * 7) % 10, y: 100, z: 5.5 + (i * 3) % 10});
      if (i % 3 === 0) entity.addTag("a");
      if (i % 4 === 0) entity.addTag("b");
    }
    const pigs = () => fresh.entities().filter(e => e.type === "minecraft:pig");
    const report = {steps: []};
    const step = (name, change) => {
      const before = JSON.stringify(hints.map(hint => list(host, hint)));
      const result = change();
      const now = hints.map(hint => list(host, hint)), expected = hints.map(hint => list(fresh, hint));
      report.steps.push({name, result, changed: before !== JSON.stringify(now), same: JSON.stringify(now) === JSON.stringify(expected),
        ...(hints[4] && {pigs: now[4].length === pigs().length})});
    };
    session.beginTick();
    step("query", () => run("gamerule commandblockoutput"));
    step("summon", () => run("summon pig 6 100 6"));
    step("tag add", () => run("tag @e[type=pig] add a"));
    step("tag add again", () => run("tag @e[type=pig] add a"));
    step("tag remove", () => run("tag @e[type=pig,c=2] remove a"));
    step("tp", () => run("tp @e[type=pig,c=1] 9.5 100 9.5"));
    step("tp to another dimension", () => run("execute as @e[type=pig,c=1] in nether run tp @s 0 100 0"));
    step("summonMarker", () => host.summonMarker("minecraft:overworld", [7, 100, 7], {type: "compound", value: new Map()}));
    step("killEntity", () => host.killEntity(pigs()[0].id));
    step("kill", () => run("kill @e[type=armor_stand,tag=b]"));
    step("setblock", () => run("setblock 8 99 8 stone"));
    // Something the session does not see: only the kept listing can miss it, so this shows that listings are kept.
    host.entities();
    overworld.spawnEntity("minecraft:pig", {x: 5.5, y: 100, z: 5.5});
    report.kept = fresh.entities().length - host.entities().length;
    session.endTick();
    report.after = fresh.entities().length - host.entities().length;
    console.warn("ENTITY_ROSTER " + JSON.stringify(report));
  } catch (error) {
    console.warn("ENTITY_ROSTER " + JSON.stringify({error: String(error), stack: error.stack}));
  }
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack], betaApis: true});
    try {
      await bds.exec("gamerule doMobSpawning false");
      expect((await bds.exec("tickingarea add 0 100 0 15 100 15 entity_roster")).result?.successCount).toBe(1);
      await expect.poll(async () => (await bds.request<boolean>("loaded", {pos: [5, 100, 5], dimension: "overworld"})).result,
        {timeout: 30_000}).toBe(true);
      bds.console("scriptevent je2be:entity_roster");
      await waitForLog(bds.log, line => line.includes("ENTITY_ROSTER ")).catch(() => { throw Error(bds.log.join("\n")); });
      const [report] = jsonLines(bds.log, "ENTITY_ROSTER") as [{steps: {name: string; result: {success: boolean}; changed: boolean; same: boolean; pigs: boolean}[]; kept: number; after: number}];
      expect(report).not.toHaveProperty("error");
      for (const {name, same, pigs} of report.steps) expect({name, same, pigs}).toEqual({name, same: true, pigs: true});
      // The steps really changed what a selection sees, so a stale answer would differ.
      expect(report.steps.filter(step => !step.changed).map(({name}) => name)).toEqual(["query", "tag add again", "setblock"]);
      expect(report.kept).toBe(1);
      expect(report.after).toBe(0);
    } finally { await bds.stop(); }
  } finally { rmSync(root, {recursive: true, force: true}); }
});
