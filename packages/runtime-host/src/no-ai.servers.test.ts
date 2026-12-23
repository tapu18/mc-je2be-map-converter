// #1295: `NoAI` of the mobs that Bedrock stops by their movement (core features/entity/no-ai.ts), on each type: saved in
// the Java world, summoned by the runtime, given an effect, over a restart, and released. The types left out are
// stopped by the movement directly, to record why. The scenario datapack/noai-mobs compares cats and villagers with Java.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, jsonLines, paths } from "@je2be/bridge";
import { CommandParser, noAiTypes, serializeCommandIR, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { buildConvertedWorld } from "../../bridge/src/scenario/run.ts";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const ir = (line: string) => { const parsed = parser.parse(line); if (!parsed.ok) throw Error(`${line}: ${parsed.error.message}`); return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(line, parsed.nodes)}); };

const stoppable = [...noAiTypes].map(id => id.slice("minecraft:".length)).filter(type => type !== "copper_golem");
/** Types whose effect is also tried. */
const effected = ["cat", "villager", "pig", "wolf"];
/** Types left out (no-ai.ts). The observer stops them by the movement directly. */
const excluded = ["wandering_trader", "rabbit", "slime", "frog", "bee", "allay", "enderman", "bat", "goat", "llama", "zombie", "evoker", "camel", "iron_golem", "panda"];

/** `s`: saved with NoAI, `m`: summoned with NoAI by the runtime, `e`: saved with NoAI and given an effect, `c`: saved without, `x`: excluded type. */
type Pen = {tag: string; type: string; group: "s" | "m" | "e" | "c" | "x"; x: number; z: number};
const pens: Pen[] = [
  ...stoppable.flatMap(type => (["s", "m", "c"] as const).map(group => ({type, group}))),
  ...effected.map(type => ({type, group: "e" as const})),
  ...excluded.map(type => ({type, group: "x" as const})),
].map(({type, group}, n) => ({tag: `${group}_${type}`, type, group, x: 3 + (n % 8) * 7, z: 3 + Math.floor(n / 8) * 7}));
const at = ({x, z}: Pen) => `${x}.5 88 ${z}.5`;
const of = (group: Pen["group"]) => pens.filter(pen => pen.group === group);
const tagsOf = (group: Pen["group"]) => of(group).map(({tag}) => tag);

const lines = {
  summon: of("m").map(pen => `summon ${pen.type} ${at(pen)} {NoAI:1b,PersistenceRequired:1b,Tags:["${pen.tag}"]}`),
  effect: of("e").map(({tag}) => `effect give @e[tag=${tag},limit=1] speed 2 1`),
  read: [...of("s"), ...of("m"), ...of("e")].map(({tag}) => `data get entity @e[tag=${tag},limit=1] NoAI`),
  release: [...of("s").map(({tag}) => `data merge entity @e[tag=${tag},limit=1] {NoAI:0b}`), ...of("m").map(({tag}) => `data remove entity @e[tag=${tag},limit=1] NoAI`)],
};

const observer = `
import {system, world} from "@minecraft/server";
import {session, deserializeCommandIR} from "./main.js";
const lines = ${JSON.stringify(Object.fromEntries(Object.entries(lines).map(([name, list]) => [name, list.map(ir)])))};
const tags = ${JSON.stringify(Object.fromEntries((["s", "m", "e", "c", "x"] as const).map(group => [group, tagsOf(group)])))};
const dim = () => world.getDimension("overworld");
const out = (kind, row) => console.warn("NOAI_TEST " + JSON.stringify({kind, ...row}));
const run = name => lines[name].map(line => { const {core} = session.execute(deserializeCommandIR(line).document.ir); return core?.success ? core.result : core?.error ?? "not executed"; });
const one = tag => dim().getEntities({tags: [tag]})[0];
const round = value => Math.round(value * 1000) / 1000;
const speeds = list => Object.fromEntries(list.map(tag => { const m = one(tag)?.getComponent("minecraft:movement"); return [tag, m ? [round(m.currentValue), round(m.defaultValue)] : null]; }));
/** The farthest each entity goes from where it is now, horizontally, and how far it turns. */
async function watch(list, ticks) {
  const from = list.map(tag => one(tag)), start = from.map(e => e?.location), yaw = from.map(e => e?.getRotation().y);
  const most = list.map(() => 0), turned = list.map(() => 0);
  for (let i = 0; i < ticks; i++) {
    await system.waitTicks(1);
    from.forEach((e, n) => {
      if (!e?.isValid) return;
      const {x, z} = e.location; most[n] = Math.max(most[n], Math.hypot(x - start[n].x, z - start[n].z));
      turned[n] = Math.max(turned[n], Math.abs(((e.getRotation().y - yaw[n] + 540) % 360) - 180));
    });
  }
  return Object.fromEntries(list.map((tag, n) => [tag, from[n] ? {moved: round(most[n]), turned: round(turned[n]), gone: !from[n].isValid} : null]));
}
const llamas = () => dim().getEntities({type: "minecraft:trader_llama"}).length;
const ops = {
  async first() {
    out("summoned", {result: run("summon")});
    // The excluded types are stopped directly, to see what the movement does to them.
    for (const tag of tags.x) { const e = one(tag), m = e?.getComponent("minecraft:movement"); if (m) { m.setCurrentValue(0); e.clearVelocity(); } }
    await system.waitTicks(3);
    out("effect", {result: run("effect")});
    // The effect gives the speed back within this tick; the runtime takes it away again at its tick.
    out("state", {reads: run("read"), speeds: speeds([...tags.s, ...tags.m]), effected: speeds(tags.e), llamas: llamas(), moved: await watch([...tags.s, ...tags.m, ...tags.e, ...tags.c, ...tags.x], 200)});
    out("after_effect", {speeds: speeds(tags.e)});
  },
  async second() {
    out("restarted", {reads: run("read"), speeds: speeds([...tags.s, ...tags.m, ...tags.e]), moved: await watch([...tags.s, ...tags.m, ...tags.e], 200)});
    const result = run("release");
    out("released", {result, speeds: speeds([...tags.s, ...tags.m]), moved: await watch([...tags.s, ...tags.m], 600)});
  },
};
system.afterEvents.scriptEventReceive.subscribe(({id, message}) => {
  if (id !== "test:noai") return;
  (async () => {
    while (!session || ![...tags.s, ...tags.c].every(one)) await system.waitTicks(1);
    await ops[message]();
    out("done", {});
  })().catch(error => out("error", {error: String(error) + error.stack}));
});`;

it("keeps each mob Bedrock can stop in place, over an effect and a restart, and lets it go", async () => {
  const pen = ({x, z}: Pen) => [`fill ${x - 3} 88 ${z - 3} ${x + 3} 90 ${z + 3} glass`, `fill ${x - 2} 88 ${z - 2} ${x + 2} 89 ${z + 2} air`];
  const saved = pens.filter(({group}) => group !== "m").map(pen => `summon ${pen.type} ${at(pen)} {${pen.group === "c" ? "" : "NoAI:1b,"}PersistenceRequired:1b,Tags:["${pen.tag}"]}`);
  const {work, world, report} = await buildConvertedWorld({
    id: "no-ai", description: "", setup: ["gamerule spawn_mobs false", "fill 0 87 0 59 87 59 stone", "fill 0 91 0 59 91 59 stone", ...pens.flatMap(pen), ...saved],
    actions: [], observe: {},
  }, []);
  let bds: BedrockServer | undefined;
  try {
    // Only the excluded types keep the warning.
    const warned = report.entities.fields.filter(({field}) => field === "NoAI").map(({type}) => type.replace("minecraft:", "")).sort();
    expect(warned).toEqual([...new Set(excluded)].sort());
    const pack = join(world, "behavior_packs/je2be_init"), file = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(join(pack, "scripts/observer.js"), observer);
    manifest.modules[0].entry = "scripts/observer.js";
    writeFileSync(file, JSON.stringify(manifest));
    bds = await BedrockServer.start({world, worldSettings: "preserve", tickingArea: [0, 0, 63, 63]});
    const measure = async (step: string) => {
      const from = bds!.log.length;
      bds!.console(`scriptevent test:noai ${step}`);
      await expect.poll(() => bds!.log.slice(from).some(line => /NOAI_TEST .*"kind":"(?:done|error)"/.test(line)), {timeout: 200_000, interval: 100}).toBe(true);
      const rows = Object.fromEntries(jsonLines<Record<string, any>>(bds!.log.slice(from), "NOAI_TEST").map(({kind, ...row}) => [kind, row]));
      expect(rows.error).toBeUndefined();
      return rows;
    };
    const stopped = [...tagsOf("s"), ...tagsOf("m"), ...tagsOf("e")];
    const held = (rows: Record<string, any>) => {
      expect(rows.reads).toEqual(stopped.map(() => 1));
      for (const tag of stopped) {
        if (rows.speeds[tag] !== undefined || !tag.startsWith("e_")) expect(rows.speeds[tag]?.[0], tag).toBe(0);
        expect(rows.moved[tag], tag).toMatchObject({gone: false});
        expect(rows.moved[tag].moved, tag).toBeLessThanOrEqual(0.05);
      }
    };
    const first = await measure("first");
    console.log("first", JSON.stringify(first));
    expect(first.summoned.result).toEqual(tagsOf("m").map(() => 1));
    expect(first.effect.result).toEqual(tagsOf("e").map(() => 1));
    held(first.state);
    for (const tag of tagsOf("e")) expect(first.after_effect.speeds[tag]?.[0], tag).toBe(0);
    bds = await bds.restart();
    const second = await measure("second");
    console.log("second", JSON.stringify(second));
    held(second.restarted);
    expect(second.released.result).toEqual([...tagsOf("s"), ...tagsOf("m")].map(() => 1));
    // The movement comes back; which of them walks within the time is left to chance.
    for (const tag of [...tagsOf("s"), ...tagsOf("m")]) {
      const [current, usual] = second.released.speeds[tag];
      expect(current, tag).toBeGreaterThan(0);
      expect(current, tag).toBeCloseTo(usual, 3);
    }
    // Each type walks without the flag: the one that never had it, or one of the two after the release (three chances).
    for (const type of stoppable) {
      const walked = [first.state.moved[`c_${type}`], second.released.moved[`s_${type}`], second.released.moved[`m_${type}`]].map(({moved}) => moved);
      expect(Math.max(...walked), type).toBeGreaterThan(0.05);
    }
  } finally {
    await bds?.stop();
    rmSync(work, {recursive: true, force: true});
  }
}, 900_000);
