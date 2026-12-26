import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BedrockServer } from "@je2be/bridge";
import { writeInitPack } from "@je2be/converter";
import { afterAll, beforeAll, expect, it } from "vitest";
import { jsonLines, waitForLog } from "../../bridge/src/poc-kit.ts";

// Inside a tick the host keeps the entities it looked up by ID, with what was read of them, until something may have
// changed them, and it asks for each Dimension once (#1507). After each operation of one tick, the kept answer must equal
// that of a second session outside a tick, which looks up every time.

const root = mkdtempSync(join(tmpdir(), "je2be-entity-by-id-"));
let bds: BedrockServer;
beforeAll(async () => {
  writeInitPack(root);
  const pack = join(root, "behavior_packs", "je2be_init"), main = join(pack, "scripts", "main.js");
  renameSync(main, join(pack, "scripts", "runtime.js"));
  writeFileSync(main, `
import { system, world } from "@minecraft/server";
import { RuntimeSession } from "./runtime.js";
const ids = ["overworld", "nether", "the_end"];
let held;
const lookups = () => {
  const session = new RuntimeSession();
  const overworld = world.getDimension("overworld");
  const host = session.state.host, fresh = new RuntimeSession().state.host;
  const context = {position: [8, 100, 8], rotation: [0, 0], anchor: "feet", dimension: "minecraft:overworld"};
  const run = (command, executor) => session.rewriteHost.runCommand(command, {...context, ...(executor && {executor})});
  const spawn = (type, x) => overworld.spawnEntity(type, {x, y: 100, z: 5.5});
  const [pig, cow, stand, sheep] = ["pig", "cow", "armor_stand", "sheep"].map((type, i) => spawn("minecraft:" + type, 4.5 + 2 * i).id);
  const [killed, other] = [7, 8].map(x => spawn("minecraft:armor_stand", x).id);
  const all = [pig, cow, stand, sheep, killed, other];
  // JSON.stringify reads every attribute, so each one is kept before the next change.
  const read = source => all.map(id => JSON.stringify(source.entityById(id) ?? null));
  const report = {steps: []};
  const step = (name, change) => {
    const before = read(host), result = change(), now = read(host), expected = read(fresh);
    report.steps.push({name, result, changed: now.filter((one, i) => one !== before[i]).length, now, expected});
  };
  session.beginTick();
  step("query", () => run("gamerule commandblockoutput"));
  step("move", () => run("tp @s ~1 ~2 ~1", pig));
  step("move again", () => run("tp @s ~1 ~ ~", pig));
  step("turn", () => run("tp @s ~ ~ ~ 90 0", cow));
  step("turn by the host", () => host.writeEntityTransform(sheep, {rotation: [45, 0]}));
  step("move by the host", () => host.writeEntityTransform(stand, {position: [9.5, 101, 9.5]}));
  step("tag", () => run("tag @s add a", pig));
  step("tag again", () => run("tag @s add a", pig));
  step("untag", () => run("tag @s remove a", pig));
  step("kill", () => run("kill @s", cow));
  step("killEntity", () => host.killEntity(sheep));
  step("kill an armor stand", () => run("kill @s", killed));
  step("killEntity of an armor stand", () => host.killEntity(other));
  step("other dimension", () => run("execute in nether run tp @s 0 100 0", pig));
  // Something the session does not see: only a kept entity can miss it, so this shows that they are kept.
  read(host);
  world.getEntity(stand).addTag("unseen");
  report.kept = !host.entityById(stand).tags.includes("unseen") && fresh.entityById(stand).tags.includes("unseen");
  session.endTick();
  report.after = host.entityById(stand).tags.includes("unseen");
  return report;
};
// A Dimension kept since the first call against a new one.
const dimensions = () => {
  held ??= ids.map(id => world.getDimension(id));
  const at = {x: 8, y: 100, z: 8};
  const see = dimension => {
    const loaded = dimension.isChunkLoaded(at);
    return [dimension.id, loaded, loaded ? dimension.getBlock(at)?.typeId : null, dimension.getEntities().map(e => e.id).sort()];
  };
  return {held: held.map(see), fresh: ids.map(id => see(world.getDimension(id)))};
};
system.afterEvents.scriptEventReceive.subscribe(({id, message}) => {
  const run = {"je2be:by_id": lookups, "je2be:dimensions": dimensions}[id];
  if (!run) return;
  let report;
  try { report = run(); } catch (error) { report = {error: String(error), stack: error.stack}; }
  console.warn("BY_ID_" + message + " " + JSON.stringify(report));
});
`);
  bds = await BedrockServer.start({behaviorPacks: [pack], betaApis: true});
  await bds.exec("gamerule doMobSpawning false");
}, 120_000);
afterAll(async () => { await bds?.stop(); rmSync(root, {recursive: true, force: true}); });

const report = async (event: string, name: string): Promise<unknown> => {
  const from = bds.log.length; // A retry uses the same names on the same server.
  bds.console(`scriptevent je2be:${event} ${name}`);
  await waitForLog(bds.log, line => line.includes(`BY_ID_${name} `), undefined, from).catch(() => { throw Error(bds.log.join("\n")); });
  const [found] = jsonLines(bds.log, `BY_ID_${name}`, from);
  expect(found).not.toHaveProperty("error");
  return found;
};
const loaded = (dimension: string, value: boolean) => expect.poll(async () => (await bds.request<boolean>("loaded", {pos: [8, 100, 8], dimension})).result,
  {timeout: 30_000}).toBe(value);

it("shows moves, turns, tags, removals and dimension changes of the same tick in the next lookup by ID in BDS", async () => {
  expect((await bds.exec("tickingarea add 0 100 0 15 100 15 by_id")).result?.successCount).toBe(1);
  await loaded("overworld", true);
  type Step = {name: string; result: {success: boolean}; changed: number; now: string[]; expected: string[]};
  const {steps, kept, after} = await report("by_id", "lookups") as {steps: Step[]; kept: boolean; after: boolean};
  for (const {name, now, expected} of steps) expect({name, now}).toEqual({name, now: expected});
  // Every other step really changed one entity, so a stale answer would differ. A killed mob is still
  // found in its tick, but an armor stand is removed at once.
  expect(steps.map(({name, changed}) => [name, changed])).toEqual([["query", 0], ["move", 1], ["move again", 1], ["turn", 1], ["turn by the host", 1],
    ["move by the host", 1], ["tag", 1], ["tag again", 0], ["untag", 1], ["kill", 0], ["killEntity", 0],
    ["kill an armor stand", 1], ["killEntity of an armor stand", 1], ["other dimension", 1]]);
  expect({kept, after}).toEqual({kept: true, after: true});
});

it("keeps a Dimension usable and current while its chunks load, change and unload in BDS", async () => {
  type Seen = [id: string, loaded: boolean, block: string | null, entities: string[]];
  const compare = async (name: string) => {
    const seen = await report("dimensions", name) as {held: Seen[]; fresh: Seen[]};
    expect(seen.held, name).toEqual(seen.fresh);
    return seen.held[1]!;
  };
  expect((await compare("unloaded"))[1]).toBe(false);
  expect((await bds.exec("execute in nether run tickingarea add 0 100 0 15 100 15 by_id_nether")).result?.successCount).toBe(1);
  // Removed even after a failure: a retry on the same server starts from the unloaded chunk and adds the area again.
  try {
    await loaded("nether", true);
    // The pig sent here by the test above makes setblock fail for a few ticks after the chunk reads as loaded (#1555).
    await expect.poll(async () => (await bds.exec("execute in nether run setblock 8 100 8 gold_block")).result?.successCount, {timeout: 30_000}).toBe(1);
    await bds.exec("execute in nether run summon armor_stand 4 100 4");
    const [, , block, entities] = await compare("loaded");
    expect(block).toBe("minecraft:gold_block");
    expect(entities.length).toBeGreaterThan(0);
    expect((await bds.exec("execute in nether run setblock 8 100 8 stone")).result?.successCount).toBe(1);
    expect((await compare("changed"))[2]).toBe("minecraft:stone");
  } finally {
    await bds.exec("execute in nether run tickingarea remove by_id_nether");
    await loaded("nether", false);
  }
  expect((await compare("gone"))[1]).toBe(false);
});
