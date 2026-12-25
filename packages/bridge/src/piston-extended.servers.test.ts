// ピストンの台の `extended` が、伸縮の間にコマンドと Script API からどう見えるか（#1421）。
// Java は毎 tick、tick 関数と tick の合間（RCON で呼ぶ関数）で調べる。BE は変換したワールドで、ピストンの部品の `state` を毎 tick 読む。
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { convertWorld, fixedJavaVersion, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { BedrockServer } from "./bedrock.ts";
import { paths } from "./paths.ts";
import { rewriteResources } from "./rewrite-resources.ts";
import { loadScenarioDatapack, startScenarioJava } from "./scenario/datapack.ts";
import { javaTicks } from "./scenario/run-java.ts";

const chunkerVersion = (JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8")) as {chunker: {version: string}}).chunker.version;
const chunkerJar = join(paths.servers, "tools", `chunker-cli-${chunkerVersion}.jar`);
const y = -50, STEPS = 10;

// 上向きのピストン。動力は台の下、押すブロックは台の上に置く
const pistons = (["piston", "sticky_piston"] as const).flatMap((id, row) => ([undefined, "stone", "obsidian"] as const).flatMap((load, column) => [false, true].map((extended, i) => ({
  name: `${id}_${load ?? "empty"}_${extended ? "saved" : "new"}`, id, load, extended, at: [8 + column * 4 + i * 16, y, 8 + row * 4] as [number, number, number],
}))));
const under = ([x, , z]: number[]) => `${x} ${y - 1} ${z}`;
const power = (on: boolean) => pistons.map(({ at }) => `setblock ${under(at)} ${on ? "redstone_block" : "air"}`);
/** Which of the three states Java shows: E(xtended), R(etracted) or M(oving). */
const look = (probe: string, step: string) => pistons.flatMap(({ name, id, at }) => [[`${id}[extended=true]`, 1], [`${id}[extended=false]`, 2], ["moving_piston", 3]].map(([block, value]) =>
  `execute if block ${at.join(" ")} ${block} run scoreboard players set ${name}/${probe}/${step} p ${value}`));

type Timeline = Record<string, string>;

it("shows how a piston base looks while it moves", async () => {
  await setupJavaGrammar(javaGrammarSources().find(source => source.version === fixedJavaVersion)!);
  const work = mkdtempSync(join(tmpdir(), "je2be-piston-"));
  const steps = ["on", "off"].flatMap(phase => Array.from({ length: STEPS }, (_, i) => `${phase}${i}`));
  const datapack = {
    functions: Object.fromEntries([
      ["t:tick", steps.map((step, i) => `execute if score now p matches ${i} run function t:tick/${step}`)],
      ["t:on", power(true)], ["t:off", power(false)],
      ...["tick", "between"].flatMap(probe => steps.map(step => [`t:${probe}/${step}`, look(probe, step)])),
    ]) as Record<string, string[]>,
    functionTags: { "minecraft:tick": { values: ["t:tick"] } },
  };
  try {
    const java: Record<string, Timeline> = { tick: {}, between: {} };
    const converted = join(work, "converted");
    const server = await startScenarioJava(datapack);
    try {
      await server.exec("tick freeze");
      await server.exec("scoreboard objectives add p dummy");
      for (const { id, at, load, extended } of pistons) {
        await server.exec(`setblock ${at.join(" ")} ${id}[facing=up]`);
        if (load) await server.exec(`setblock ${at[0]} ${y + 1} ${at[2]} ${load}`);
        if (extended) await server.exec(`setblock ${under(at)} redstone_block`);
      }
      await javaTicks(server, 6);
      await loadScenarioDatapack(server, datapack, []);
      await server.dump({});
      const saved = join(work, "saved");
      cpSync(server.worldDirectory, saved, { recursive: true });
      convertWorld(saved, converted, { java: paths.java, chunkerJar, rewrite: await rewriteResources() });
      for (const [i, step] of steps.entries()) {
        if (i % STEPS === 0) await server.exec(`function t:${step.slice(0, -1)}`);
        await server.exec(`function t:between/${step}`);
        await server.exec(`scoreboard players set now p ${i}`);
        await javaTicks(server, 1);
      }
      const { scores } = await server.dump({ scores: true });
      const p = Object.fromEntries(scores!.find(({ objective }) => objective === "p")!.scores.map(({ participant, score }) => [participant, score]));
      for (const probe of ["tick", "between"]) for (const { name } of pistons) java[probe]![name] = steps.map(step => "?ERM"[p[`${name}/${probe}/${step}`] ?? 0]).join("");
    } finally { await server.stop(); }

    const pack = join(converted, "behavior_packs/je2be_init"), manifestPath = join(pack, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { modules: { type: string; entry: string }[] };
    manifest.modules.find(({ type }) => type === "script")!.entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts/probe.js"), `
import { system, world } from "@minecraft/server";
import * as main from "./main.js";
const pistons = ${JSON.stringify(pistons)}, steps = ${JSON.stringify(steps)};
const call = id => ({source:"function "+id,context:[],command:{name:"function",nodes:[{kind:"argument",name:"name",parser:"minecraft:function",start:9,end:9+id.length,value:{kind:"resource",id,tag:false}}]}});
const dim = () => world.getDimension("overworld");
const state = ({at: [x, y, z]}) => ({Expanded: "E", Expanding: "e", Retracted: "R", Retracting: "r"})[dim().getBlock({x, y, z}).getComponent("minecraft:piston").state] ?? "?";
const head = ({at: [x, y, z]}) => /piston_arm_collision$/.test(dim().getBlock({x, y: y + 1, z}).typeId) ? "H" : ".";
const result = {state: {}, head: {}, judged: {}};
const add = (kind, name, value) => { result[kind][name] = (result[kind][name] ?? "") + value; };
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "probe:run") return;
  try {
    for (let i = 0; i < 400 && !(main.session && dim().getBlock({x: 8, y: ${y}, z: 8})); i++) await system.waitTicks(1);
    await system.waitTicks(20);
    for (const [i, step] of steps.entries()) {
      if (i % ${STEPS} === 0) for (const {at: [x, , z]} of pistons) dim().setBlockType({x, y: ${y - 1}, z}, i ? "minecraft:air" : "minecraft:redstone_block");
      main.session.execute(call("t:between/" + step));
      for (const p of pistons) {
        add("state", p.name, state(p));
        add("head", p.name, head(p));
        add("judged", p.name, "?ERM"[main.session.state.scores.get(p.name + "/between/" + step, "p") ?? 0]);
      }
      await system.waitTicks(1);
    }
    console.warn("PISTON_RESULT " + JSON.stringify(result));
  } catch (e) { console.warn("PISTON_ERROR " + e + e.stack); }
});
`);
    const bds = await BedrockServer.start({ world: converted, betaApis: true, worldSettings: "preserve" });
    let bedrock: Record<"state" | "head" | "judged", Timeline>;
    try {
      await bds.exec("tickingarea add 0 0 0 63 0 63 piston_probe");
      bds.console("scriptevent probe:run run");
      const found = await bds.waitForLog(l => /PISTON_(RESULT|ERROR)/.test(l), 90_000, "probe");
      expect(found).not.toContain("PISTON_ERROR");
      bedrock = JSON.parse(found.split("PISTON_RESULT ")[1]!);
    } finally { await bds.stop(); }
    console.log(`Piston bases: ${JSON.stringify({ java, bedrock }, null, 1)}`);

    for (const { name, load, extended } of pistons) {
      const blocked = load === "obsidian";
      // Java: extended from the first tick of the push, and neither value for 2 ticks of the pull.
      const expected = blocked ? /^R+$/ : extended ? /^E+MMR+$/ : /^RE+MMR+$/;
      for (const probe of ["tick", "between"] as const) expect(java[probe]![name], `${probe} ${name}`).toMatch(expected);
      // Bedrock goes through the same states. How long the redstone takes is its own.
      expect(bedrock.state[name], name).toMatch(blocked ? /^R+$/ : extended ? /^E+r+R+$/ : /^R+e+E+r+R+$/);
      const read: Record<string, string> = { e: "E", E: "E", r: "M", R: "R" };
      // The runtime's functions judge the base as Java shows that state. A retracting base has no value.
      expect(bedrock.judged[name], name).toBe([...bedrock.state[name]!].map(state => read[state]!.replace("M", "?")).join(""));
    }
  } finally { rmSync(work, { recursive: true, force: true }); }
}, 300_000);
