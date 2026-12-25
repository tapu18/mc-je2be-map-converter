import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { jsonLines } from "../../packages/bridge/src/poc-kit.ts";

const here = dirname(fileURLToPath(import.meta.url));
type Row = {phase: string; name: string; delay: number; y: number | null};
const delays = [0, 1, 2, 3, 5, 10, 20, 40];

it("switches gravity of an existing armor stand through an overridden definition", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-gravity-"));
  try {
    cpSync(join(here, "pack"), pack, {recursive: true});
    await build({entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/server"]});
    let bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 31, 31]});
    try {
      const run = async (phase: string) => {
        bds.console(`scriptevent probe:gravity ${phase}`);
        await bds.waitForLog(line => line.includes(`GRAVITY_DONE {"phase":"${phase}"}`) || line.includes("GRAVITY_ERROR"), 60_000, `gravity ${phase}`);
      };
      // `fill` places nothing until every chunk of its range is loaded (#1464).
      await expect.poll(async () => (await bds.exec("fill 0 89 0 31 89 31 stone")).result?.successCount, {timeout: 20_000}).toBe(1);
      await run("before");
      const log = [...bds.log];
      bds = await bds.restart();
      await expect.poll(async () => (await bds.request("loaded", {pos: [10, 90, 4]})).result, {timeout: 10_000}).toBe(true);
      await run("after");
      log.push(...bds.log);
      const rows = jsonLines<Row>(log, "GRAVITY_ROW");
      const states = jsonLines<Record<string, unknown>>(log, "GRAVITY_STATE");
      if (process.env.JE2BE_GRAVITY_RESULTS) writeFileSync(process.env.JE2BE_GRAVITY_RESULTS, JSON.stringify({rows, states}, null, 2) + "\n");
      expect(log.filter(line => line.includes("GRAVITY_ERROR"))).toEqual([]);
      const ys = (phase: string, name: string) => rows.filter(row => row.phase === phase && row.name === name).map(row => row.y);
      const still = delays.map(() => 100);
      // The added group stops gravity, also when added by the summon event, and survives a restart.
      expect(ys("disabled", "g_subject")).toEqual(still);
      expect(ys("disabled", "g_summoned")).toEqual(still);
      expect(ys("restarted", "g_subject")).toEqual(still);
      expect(ys("restarted", "g_summoned")).toEqual(still);
      // The control falls to the floor; a stand that was already falling keeps drifting unless its velocity is cleared.
      expect(ys("disabled", "g_control").at(-1)).toBe(90);
      const drift = ys("disabled", "g_falling") as number[];
      expect(drift.at(-1)!).toBeLessThan(drift[0]! - 1);
      expect(new Set(ys("disabled", "g_cleared")).size).toBe(1);
      // Swapping back to the gravity group restores falling (same samples as Java below), also after a restart.
      const falling = [100, 100, 99.9216, 99.7664, 99.2315, 96.6537, 90, 90];
      for (const phase of ["enabled", "restarted_enabled"]) ys(phase, "g_subject").forEach((y, i) => expect(y).toBeCloseTo(falling[i]!, 3));
      // The override keeps the vanilla family, health and equipment.
      for (const state of states) expect(state).toMatchObject({subject: {family: 1, helmet: 1, health: 6, nameTag: "subject"}});
    } finally { await bds.stop(); }
  } finally { rmSync(pack, {recursive: true, force: true}); }
});

it("records Java armor stand positions when NoGravity changes on an existing stand", async () => {
  const java = await JavaServer.start();
  const rows: Row[] = [];
  try {
    const gameTime = async () => {
      const match = (await java.exec("time query gametime")).match(/^The game time is (\d+) tick\(s\)$/);
      if (!match) throw Error("Unexpected time query");
      return Number(match[1]);
    };
    const step = async (ticks: number) => {
      const target = await gameTime() + ticks;
      await java.exec(`tick step ${ticks}`);
      for (let i = 0; i < 100 && await gameTime() < target; i++) await new Promise(resolve => setTimeout(resolve, 50));
      expect(await gameTime()).toBe(target);
    };
    const y = async (name: string) => {
      const match = (await java.exec(`data get entity @e[tag=${name},limit=1] Pos[1]`)).match(/has the following entity data: (-?[\d.E-]+)d$/);
      return match ? Number(match[1]) : null;
    };
    const track = async (phase: string, names: string[]) => {
      let delay = 0;
      for (const next of delays) {
        if (next > delay) await step(next - delay);
        delay = next;
        for (const name of names) rows.push({phase, name, delay, y: await y(name)});
      }
    };
    await java.exec("tick freeze");
    await java.exec("fill 0 89 0 31 89 31 stone");
    for (const [name, x, y0] of [["g_control", 4.5, 90], ["g_subject", 10.5, 90], ["g_falling", 16.5, 90]] as const) {
      expect(await java.exec(`summon armor_stand ${x} ${y0} 4.5 {Tags:["${name}"]}`)).toContain("Summoned");
    }
    expect(await java.exec(`summon armor_stand 22.5 100 4.5 {Tags:["g_summoned"],NoGravity:1b}`)).toContain("Summoned");
    await step(5);
    await java.exec("data modify entity @e[tag=g_subject,limit=1] NoGravity set value 1b");
    await java.exec("tp @e[tag=g_subject] 10.5 100 4.5");
    await java.exec("tp @e[tag=g_control] 4.5 100 4.5");
    await java.exec("tp @e[tag=g_falling] 16.5 110 4.5");
    await step(3);
    await java.exec("data modify entity @e[tag=g_falling,limit=1] NoGravity set value 1b");
    await track("disabled", ["g_control", "g_subject", "g_falling", "g_summoned"]);
    await java.exec("data modify entity @e[tag=g_subject,limit=1] NoGravity set value 0b");
    await track("enabled", ["g_subject"]);
    if (process.env.JE2BE_GRAVITY_RESULTS) writeFileSync(process.env.JE2BE_GRAVITY_RESULTS + ".java.json", JSON.stringify(rows, null, 2) + "\n");
    const ys = (phase: string, name: string) => rows.filter(row => row.phase === phase && row.name === name).map(row => row.y);
    expect(ys("disabled", "g_subject")).toEqual(delays.map(() => 100));
    expect(ys("disabled", "g_summoned")).toEqual(delays.map(() => 100));
    // Java stops a falling stand as soon as NoGravity is set.
    expect(new Set(ys("disabled", "g_falling")).size).toBe(1);
    const falling = [100, 100, 99.9216, 99.7664, 99.2315, 96.6537, 90, 90];
    ys("enabled", "g_subject").forEach((y, i) => expect(y).toBeCloseTo(falling[i]!, 3));
  } finally { await java.stop(); }
});

it("keeps the product armor stand override equal to the pinned vanilla definition apart from the gravity groups", () => {
  const archive = readFileSync(join(paths.bedrockServer, "behavior_packs/vanilla/__brarchive/entities.brarchive"), "latin1");
  const start = archive.indexOf('{"format_version"', archive.indexOf('"identifier":"minecraft:armor_stand"') - 80);
  let depth = 0, end = start;
  for (; end < archive.length; end++) {
    if (archive[end] === "{") depth++;
    else if (archive[end] === "}" && --depth === 0) break;
  }
  const vanilla = JSON.parse(archive.slice(start, end + 1));
  const product = JSON.parse(readFileSync(join(here, "../../packages/runtime-host/pack/entities/armor_stand.json"), "utf8"));
  const {component_groups: groups, events, ...rest} = product["minecraft:entity"];
  const {events: vanillaEvents, ...vanillaRest} = vanilla["minecraft:entity"];
  expect(vanillaEvents).toEqual({});
  expect(vanilla["minecraft:entity"].component_groups).toBeUndefined();
  expect({...product, "minecraft:entity": rest}).toEqual({...vanilla, "minecraft:entity": vanillaRest});
  expect(Object.keys(groups)).toEqual(["je2be:no_gravity", "je2be:gravity"]);
  expect(Object.keys(events)).toEqual(["je2be:no_gravity_add", "je2be:no_gravity_remove"]);
});
