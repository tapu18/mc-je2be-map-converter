import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, jsonLines, paths } from "@je2be/bridge";

// #970. JE2BE_AGE_RECORD=1 rewrites the recorded files. JE2BE_AGE_LONG=1 also waits for the native lifetime of items
// (about 7 minutes) and the growth of babies (about 25 minutes); results.json is recorded with it.
const here = dirname(fileURLToPath(import.meta.url));
type Row = Record<string, any>;
const long = Boolean(process.env.JE2BE_AGE_LONG), record = Boolean(process.env.JE2BE_AGE_RECORD);

it("measures item lifetimes, respawning and baby events", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-age-"));
  try {
    cpSync(join(here, "pack"), pack, { recursive: true });
    await build({ entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/server", "@minecraft/server-gametest"] });
    let bds = await BedrockServer.start({ behaviorPacks: [pack], betaApis: true, tickingArea: [0, 0, 31, 31] });
    let log: string[] = [];
    try {
      const finish = (name: string, timeout: number) => bds.waitForLog(line => line.includes(`AGE_DONE ${name}`) || line.includes(`AGE_ERROR ${name}`), timeout, name);
      bds.console("scriptevent probe:age quick");
      await finish("quick", 240_000);
      const runs = long ? ["lifetime", "growth"] : ["unload"];
      for (const run of runs) bds.console(`scriptevent probe:age ${run}`);
      for (const run of runs) await finish(run, 1_700_000);
      bds.console("scriptevent probe:age keep");
      await finish("keep", 10_000);
      log = bds.log;
      bds = await bds.restart();
      await bds.waitForLog(line => line.includes('"kind":"load"') && line.includes("kept"), 60_000, "load");
    } finally { await bds.stop(); }
    const before = jsonLines<Row>(log, "AGE_ROW"), after = jsonLines<Row>(bds.log, "AGE_ROW").filter(row => row.kind === "load").map(row => ({ ...row, kind: "load after restart" }));
    const rows: Row[] = [...before, ...after];
    if (record) writeFileSync(join(here, "results.json"), "[\n" + rows.map(row => JSON.stringify(row)).join(",\n") + "\n]\n");
    expect(log.filter(line => line.includes("AGE_ERROR"))).toEqual([]);
    const of = (kind: string) => rows.filter(row => row.kind === kind);

    const growthless = ["skeleton_horse", "wandering_trader", "zombie_horse"];
    for (const row of of("mob")) {
      if (growthless.includes(row.type)) { expect(row.grow.error, row.type).toContain("does not exist"); continue; }
      const grow = { dolphin: "ageable_grow_up", rabbit: "grow_up" }[row.type as string] ?? "minecraft:ageable_grow_up";
      expect(row.born, row.type).toEqual({ now: false, next: row.type !== "sulfur_cube", duration: row.type === "sniffer" ? 2400 : 1200, growUp: grow });
      expect(row.grow, row.type).toMatchObject({ next: false, duration: null });
      // Events run in order, and the last one in a tick decides.
      expect([row.bornThenGrow.duration, row.growThenBorn.growUp], row.type).toEqual([null, grow]);
    }
    for (const row of of("respawn")) {
      expect(row).toMatchObject({ tags: ["probe_tag"], name: "Named", value: 5, amount: 7 });
      expect(row.path[0]).toEqual({ location: row.before.location, velocity: row.before.velocity });
    }
    // A respawned item keeps the path of an undisturbed one.
    expect(of("respawn").find(row => row.moving)!.path).toEqual(of("fall")[0]!.fall);
    expect(of("pickup").map(row => [row.total, row.left])).toEqual([[3, 0], [3, 0]]);
    // The larger stack stays.
    expect(of("merge").map(row => [row.old, row.fresh])).toEqual([[null, 5], [3, null]]);
    for (const row of of("spawn event")) expect(row).toMatchObject({ delay: 0, cause: "Spawned", loaded: false });
    // The native clock of an item stops while it is not loaded, and a merged stack takes the younger age.
    for (const row of of("lifetime")) {
      const expected = 6000 + (row.away ?? 0) + (row.how === "merged 2000 ticks later" ? 2000 : 0);
      expect(Math.abs(row.removed - expected), row.how).toBeLessThanOrEqual(5);
    }
    if (long) expect(of("growth").find(row => row.name === "plain")!.ticks).toBeGreaterThanOrEqual(24000);
    // #1112: a property written in beforeEvents.entityRemove while the chunk unloads is sometimes not saved (1 in 42
    // runs on CI), so only what always holds is expected: the item leaves and comes back. The next test measures the loss.
    const away = JSON.stringify([...of("unload"), ...of("reload")]);
    console.log(`entity-age away: ${away}`);
    expect(of("unload")[0], away).toMatchObject({ valid: false, removed: { before: expect.stringMatching(/^remove /) } });
    expect(of("reload")[0], away).toMatchObject({ found: true });
    expect([null, of("unload")[0]!.removed.before], away).toContain(of("reload")[0]!.saved);
    expect(of("load after restart").map(row => row.saved)).toContainEqual(expect.stringMatching(/^remove /));
  } finally { rmSync(pack, { recursive: true, force: true }); }
}, 2_000_000);

// #1267. Few items lose what beforeEvents.entityRemove wrote (1 to 11 of 1800), so the number is only printed and recorded.
it("goes back to the last ordinary write when a value written while unloading is lost", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-unload-"));
  try {
    cpSync(join(here, "pack"), pack, { recursive: true });
    await build({ entryPoints: [join(here, "unload-probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/server"] });
    const bds = await BedrockServer.start({ behaviorPacks: [pack], betaApis: true });
    try {
      bds.console("scriptevent probe:unload 2 400");
      await bds.waitForLog(line => /UNLOAD_(DONE|ERROR)/.test(line), 180_000, "unload");
    } finally { await bds.stop(); }
    expect(bds.log.filter(line => line.includes("UNLOAD_ERROR"))).toEqual([]);
    const rows = jsonLines<Row>(bds.log, "UNLOAD_ROW"), total = rows.find(row => row.kind === "total")!, lost = rows.filter(row => row.kind === "lost");
    console.log(`entity-age unload: ${JSON.stringify(rows)}`);
    if (record) writeFileSync(join(here, "unload-results.json"), "[\n" + rows.map(row => JSON.stringify(row)).join(",\n") + "\n]\n");
    expect((total.tally.kept ?? 0) + lost.length).toBe(1800);
    for (const row of lost) expect(row).toMatchObject({ last: true, ids: ["probe:early", "probe:last"] });
  } finally { rmSync(pack, { recursive: true, force: true }); }
}, 300_000);

it("lists the Java entity types that save Age", async () => {
  const types = Object.keys(JSON.parse(readFileSync(join(dirname(paths.blocksReport), "registries.json"), "utf8"))["minecraft:entity_type"].entries).sort();
  const java = await JavaServer.start({});
  const ages: Record<string, string> = {};
  try {
    for (const command of ["tick freeze", "forceload add 0 0 31 31"]) await java.exec(command);
    for (const id of types) {
      await java.exec(`summon ${id} 8.5 100 8.5 {Tags:["probe"]${id === "minecraft:item" ? ',Item:{id:"minecraft:stick"}' : ""}}`);
      const age = /following entity data: (\S+)/.exec(await java.exec("data get entity @e[tag=probe,limit=1] Age"))?.[1];
      if (age) ages[id] = age;
      for (const command of ["kill @e[tag=probe]", "tick step 1", "kill @e"]) await java.exec(command);
      await new Promise(resolve => setTimeout(resolve, 60));
    }
  } finally { await java.stop(); }
  const file = join(here, "java-types.json");
  if (record) writeFileSync(file, JSON.stringify(ages, null, 2) + "\n");
  expect(ages).toEqual(JSON.parse(readFileSync(file, "utf8")));
}, 180_000);
