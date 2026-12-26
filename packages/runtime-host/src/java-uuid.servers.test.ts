import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BedrockServer } from "@je2be/bridge";
import { writeInitPack } from "@je2be/converter";
import { afterAll, beforeAll, expect, it } from "vitest";
import { jsonLines, waitForLog } from "../../bridge/src/poc-kit.ts";

// A summon that names a Java UUID in use fails. The host remembers where it last found a UUID (#1509), so each summon is
// compared with a search of every entity made just before it.

const root = mkdtempSync(join(tmpdir(), "je2be-java-uuid-"));
let bds: BedrockServer;
beforeAll(async () => {
  writeInitPack(root);
  const pack = join(root, "behavior_packs", "je2be_init"), main = join(pack, "scripts", "main.js");
  renameSync(main, join(pack, "scripts", "runtime.js"));
  writeFileSync(main, `
import { system, world } from "@minecraft/server";
import { RuntimeSession } from "./runtime.js";
const host = new RuntimeSession().state.host;
const uuids = {marker: 1, interaction: 2, display: 3, cow: 4};
const text = n => "000005e5-0000-0000-0000-00000000000" + n;
const nbt = n => ({type: "compound", value: new Map(n === undefined ? [] : [["UUID", {type: "intArray", value: Int32Array.of(1509, 0, 0, n)}]])});
const at = [8, 100, 8];
const summons = {
  marker: (dimension, n) => host.summonMarker(dimension, at, nbt(n)),
  interaction: (dimension, n) => host.summonInteraction(dimension, at, nbt(n)),
  display: (dimension, n) => host.summonDisplay(dimension, at, "minecraft:item_display", nbt(n)),
};
const holders = n => ["overworld", "nether", "the_end"].flatMap(id => world.getDimension(id).getEntities())
  .filter(entity => entity.getDynamicProperty("je2be:java_uuid") === text(n));
let steps;
const step = (name, kind, n, dimension = "minecraft:the_nether") => {
  const used = holders(n).length > 0, {success, entity, error} = summons[kind](dimension, n);
  steps.push({name: kind + " " + name, used, success, error});
  return entity;
};
const runs = {
  same_tick: () => {
    for (const [kind, n] of Object.entries(uuids).slice(0, 3)) {
      const first = step("new", kind, n);
      for (const other of Object.keys(summons)) step("in use, " + kind, other, n);
      step("in use elsewhere", kind, n, "minecraft:overworld");
      host.killEntity(first);
      step("after killEntity", kind, n);
      step("in use again", kind, n);
      world.getEntity(holders(n)[0].id).remove();
      step("after remove", kind, n);
      step("in use at last", kind, n);
    }
    // A killed mob stays in the world until its death animation ends.
    const cow = world.getDimension("nether").spawnEntity("minecraft:cow", {x: 8, y: 100, z: 8});
    cow.setDynamicProperty("je2be:java_uuid", text(uuids.cow));
    step("of a cow", "marker", uuids.cow);
    cow.kill();
    step("of a dying cow", "marker", uuids.cow);
  },
  again: () => { for (const [kind, n] of Object.entries(uuids).slice(0, 3)) step("returned", kind, n); },
  count: () => { steps.push(Object.values(uuids).slice(0, 3).map(n => holders(n).length)); },
};
system.afterEvents.scriptEventReceive.subscribe(({id, message}) => {
  if (id !== "je2be:java_uuid") return;
  const [run, name] = message.split(" ");
  let report;
  steps = [];
  try { runs[run](); report = {steps}; } catch (error) { report = {error: String(error), stack: error.stack, steps}; }
  console.warn("JAVA_UUID_" + name + " " + JSON.stringify(report));
});
`);
  bds = await BedrockServer.start({behaviorPacks: [pack], betaApis: true});
  await bds.exec("gamerule doMobSpawning false");
}, 120_000);
afterAll(async () => { await bds?.stop(); rmSync(root, {recursive: true, force: true}); });

type Step = {name: string; used: boolean; success: boolean; error?: string};
let next = 0;
const report = async <T>(run: string): Promise<T[]> => {
  const name = `${run}_${next++}`;
  bds.console(`scriptevent je2be:java_uuid ${run} ${name}`);
  await waitForLog(bds.log, line => line.includes(`JAVA_UUID_${name} `)).catch(() => { throw Error(bds.log.join("\n")); });
  const [found] = jsonLines(bds.log, `JAVA_UUID_${name}`) as {steps: T[]}[];
  expect(found, JSON.stringify(found)).not.toHaveProperty("error");
  return found!.steps;
};
const area = async (command: string, dimension: string, loaded: boolean) => {
  expect((await bds.exec(`execute in ${dimension} run tickingarea ${command}`)).result?.successCount).toBe(1);
  await expect.poll(async () => (await bds.request<boolean>("loaded", {pos: [8, 100, 8], dimension})).result, {timeout: 30_000}).toBe(loaded);
};
const check = (steps: Step[]) => {
  for (const {name, used, success, error} of steps) expect({name, success, error}).toEqual({name, success: !used, error: used ? expect.stringContaining("already exists") : undefined});
};

it("rejects a Java UUID exactly while an entity has it, also after kill, unload and return in BDS", async () => {
  await area("add 0 100 0 15 100 15 uuid_a", "overworld", true);
  await area("add 0 100 0 15 100 15 uuid_b", "nether", true);
  const steps = await report<Step>("same_tick");
  check(steps);
  // Both answers really occur for every kind: new, after killEntity, after remove.
  for (const kind of ["marker", "interaction", "display"]) expect(steps.filter(({name, success}) => success && name.startsWith(kind)
    && !name.includes("cow")).map(({name}) => name)).toEqual([`${kind} new`, `${kind} after killEntity`, `${kind} after remove`]);
  expect(steps.find(({name}) => name === "marker of a cow")?.success).toBe(false);

  // The area around the world spawn of the overworld stays loaded.
  await area("remove uuid_b", "nether", false);
  await expect.poll(() => report("count"), {timeout: 30_000}).toEqual([[0, 0, 0]]);
  await area("add 0 100 0 15 100 15 uuid_b", "nether", true);
  await expect.poll(() => report("count"), {timeout: 30_000}).toEqual([[1, 1, 1]]);
  const returned = await report<Step>("again");
  check(returned);
  expect(returned.map(({used}) => used)).toEqual([true, true, true]);
});
