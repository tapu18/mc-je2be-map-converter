import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths, rewriteResources } from "@je2be/bridge";
import { writeInitPack, loadRewriteContext, setupJavaGrammar, javaGrammarSources, fixedJavaVersion } from "@je2be/converter";
import { collectDatapacks } from "../../converter/src/datapacks.ts";
import { layFloorSource } from "../../bridge/src/poc-kit.ts";
import { startScenarioJava, loadScenarioDatapack } from "../../bridge/src/scenario/datapack.ts";
import { withBot } from "../../../poc/tellraw-click/java-client.ts";
import { clickBot as bot, longMenuValues, menuDatapack, menuRows, receivedCommands } from "../../bridge/src/scenario/runtime-host/click.ts";

const values = menuRows.flatMap(row => row.values);

// Several tellraw lines of one function form one menu: every line's choices stay selectable (#1392).
it("offers the choices of every tellraw line shown in one tick, as Java's chat does", async () => {
  await setupJavaGrammar(javaGrammarSources().find(s => s.version === fixedJavaVersion)!);
  const resources = await rewriteResources();
  const rewrite = loadRewriteContext(resources, "snbt");
  const java = await startScenarioJava(menuDatapack);
  const chosen: number[] = [];
  let converted: ReturnType<typeof collectDatapacks>;
  try {
    const run = (command: string) => java.exec(command);
    await run("fill 5 79 5 18 79 12 stone");
    await run("scoreboard objectives add choice trigger");
    await loadScenarioDatapack(java, menuDatapack, []);
    await withBot(java, bot, undefined, async client => {
      await run(`tp ${bot} 8.5 80 8.5`); await run(`tag ${bot} add click_recipient`);
      for (const value of values) {
        const from = client.messages.length;
        await run("function probe:open");
        await expect.poll(() => client.messages.slice(from).map(receivedCommands).filter(c => c.length))
          .toEqual(menuRows.map(row => row.values.map(v => `/trigger choice set ${v}`)));
        client.command(`trigger choice set ${value}`);
        await expect.poll(() => client.messages.slice(from).some(m => m.toString("utf8").includes("commands.trigger.set.success")), {timeout: 10_000}).toBe(true);
        const scores = (await java.dump({scores: true})).scores!;
        chosen.push(scores.find(o => o.objective === "choice")!.scores.find(s => s.participant === bot)!.score);
      }
      converted = collectDatapacks(java.worldDirectory, {mappings: rewrite.mappings, blocksJson: resources.blocksJson});
      expect(converted.report.diagnostics).toEqual([]);
    });
  } finally { await java.stop(); }
  const golden = new URL("./click-menu.java.json", import.meta.url);
  if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, JSON.stringify({chosen}, null, 2) + "\n");
  expect({chosen}).toEqual(JSON.parse(readFileSync(golden, "utf8")));

  const dir = mkdtempSync(join(paths.servers, "click-menu-"));
  try {
    writeInitPack(dir, {datapacks: {schemaVersion: 1, packs: converted!.packs}, nativeCommands: converted!.nativeCommands});
    const pack = join(dir, "behavior_packs/je2be_init");
    const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules[0].entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts/probe.js"), `
import { GameMode, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import { ActionFormData } from "@minecraft/server-ui";
import { RuntimeSession, RuntimeState, deserializeCommandIR } from "./main.js";
import { datapacks } from "./datapacks.js";
import { nativeCommands } from "./data.js";
${layFloorSource}
let started = false;
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id !== "probe:menu" || started) return; started = true;
 try {
  const dim = world.getDimension("overworld");
  await layFloor(dim, "fill 5 79 5 18 79 12 stone");
  const p = spawnSimulatedPlayer({dimension: dim, x:8.5,y:80,z:8.5}, "${bot}", GameMode.Survival);
  p.addTag("click_recipient");
  const state = new RuntimeState(), native = new Map(nativeCommands);
  // Every form shown, still waiting for its answer.
  let forms = [];
  const runtime = new RuntimeSession(state, source => native.has(source) ? {command:native.get(source), completion:"synchronous"} : undefined,
   {clickForm: (player, choices) => new Promise(resolve => { forms.push({choices, resolve}); })});
  for (const pack of datapacks.packs) for (const [id, lines] of Object.entries(pack.functions)) state.functions.set(id, lines.map(line => {
    const r = deserializeCommandIR(line); if (!r.ok) throw Error(r.diagnostic); return r.document.ir;
  }));
  dim.runCommand("scoreboard objectives add choice dummy");
  state.scores.addObjective("choice","trigger"); state.scores.set(p.name,"choice",0);
  const run = id => {
   const result = runtime.execute({source:"function "+id,context:[],command:{name:"function",nodes:[{kind:"argument",name:"name",parser:"minecraft:function",start:9,end:9+id.length,value:{kind:"resource",id,tag:false}}]}});
   if (result.status !== "executed" || !(result.core.success || result.core.error === "no result")) throw Error(id+" failed "+JSON.stringify(result));
  };
  const has = value => choice => new RegExp("trigger choice set "+value+"(?![0-9])").test(choice.command);
  const cancel = () => forms.forEach(form => form.resolve({canceled:true}));
  // Answer the form that offers the value a few ticks after it opened; -1 when no form offers it.
  const choose = async value => {
   forms = []; run("probe:open"); await system.waitTicks(3);
   const form = forms.find(f => f.choices.some(has(value)));
   if (!form) return -1;
   form.resolve({canceled:false, selection: form.choices.findIndex(has(value))});
   await system.waitTicks(2); cancel(); await system.waitTicks(1);
   return state.scores.get(p.name,"choice");
  };
  const chosen = [];
  for (const value of ${JSON.stringify(values)}) chosen.push(await choose(value));
  forms = []; run("probe:open"); await system.waitTicks(3);
  const menu = forms.map(f => f.choices.map(c => c.label)), older = forms;
  // A menu of a later tick replaces the older one, whose answer runs nothing.
  forms = []; run("probe:open"); await system.waitTicks(3);
  older.forEach(f => f.resolve({canceled:false, selection:0})); await system.waitTicks(2);
  const stale = state.scores.get(p.name,"choice");
  cancel(); await system.waitTicks(1);
  forms = []; run("probe:long"); await system.waitTicks(3);
  const long = forms.map(f => f.choices.length);
  cancel();
  // The real API accepts that many buttons. Nobody can answer it here, so only an early rejection is visible.
  const form = new ActionFormData().title("long menu"); let rejected = null;
  for (let i = 0; i < ${longMenuValues.length}; i++) form.button("Room "+i);
  form.show(p).catch(e => { rejected = String(e); }); await system.waitTicks(20);
  console.warn("MENU_RESULT "+JSON.stringify({chosen, menu, stale, long, rejected}));
 } catch(e) {console.warn("MENU_ERROR "+e+e.stack);}
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack]});
    try {
      await bds.exec("tickingarea add 0 79 0 31 81 31 click_probe");
      bds.console("scriptevent probe:menu run");
      const line = await bds.waitForLog(l => /MENU_(RESULT|ERROR)/.test(l), 30_000, "click menu comparison");
      expect(line).not.toContain("MENU_ERROR");
      const result = JSON.parse(line.split("MENU_RESULT ")[1]!);
      console.log(JSON.stringify(result));
      expect(result.chosen).toEqual(chosen);
      expect(result.menu).toEqual([["Cellar: Hint 1", "Tower: Hint 1", "Tower: Hint 2", "Tower: Hint 3", "3: Hint 1", "3: Hint 2"]]);
      expect(result.stale).toBe(0);
      expect(result.long).toEqual([longMenuValues.length]);
      expect(result.rejected).toBeNull();
    } finally {await bds.stop();}
  } finally {rmSync(dir, {recursive:true, force:true});}
}, 150_000);
