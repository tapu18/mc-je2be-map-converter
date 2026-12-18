// #1064. Java（Carpet の擬似プレイヤー）の結果を results.java.json に記録し、変換したワールドを BDS で照合する。
// BDS の擬似プレイヤーは Beta APIs を使う。Beta APIs 無効での照合は接続クライアント（client.ts）で行う。
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer } from "@je2be/bridge";
import { INIT_LOG_MARK } from "@je2be/converter";
import { waitBedrockTicks } from "../../packages/bridge/src/poc-kit.ts";
import { addRuntimeProbe, probe } from "../../packages/bridge/src/runtime-probe.ts";
import { loadScenarioDatapack, startScenarioJava } from "../../packages/bridge/src/scenario/datapack.ts";
import { buildConvertedWorld, javaAction, javaTicks } from "../../packages/bridge/src/scenario/run.ts";
import { createSimulatedPlayerPack, simulatedInput, spawnSimulatedPlayers } from "../../packages/bridge/src/simulated-player.ts";
import { bedrockConsole, observe, pad, players, scenario, stands, type Observations } from "./world.ts";

const golden = new URL("./results.java.json", import.meta.url);

it("records which player each relation finds on Java", async () => {
  const java = await startScenarioJava(scenario.datapack, undefined, JavaServer.startCarpet);
  let results: Observations;
  try {
    const log: string[] = [];
    await java.exec("tick freeze");
    for (const run of scenario.setup) await javaAction(java, {run}, log);
    await loadScenarioDatapack(java, scenario.datapack!, log);
    for (const action of scenario.actions) await javaAction(java, action, log);
    for (const name of players) await java.spawnFakePlayer(name, stands[name]);
    results = await observe({
      click: async (name, button) => {
        const at = [pad[0], pad[1] + 0.8, pad[2]].join(" ");
        await java.exec(`player ${name} look at ${at}`);
        await java.exec(`player ${name} ${button === "right" ? "use" : "attack"} once`);
        await javaTicks(java, 3);
      },
      dimension: async (name, id) => {
        await java.exec(`execute in minecraft:${id === "nether" ? "the_nether" : id} run tp ${name} ${stands[name].map((v, i) => i === 1 && id === "nether" ? 100 : v).join(" ")}`);
        await javaTicks(java, 5);
      },
      leave: async name => { await java.exec(`player ${name} kill`); await javaTicks(java, 5); },
      join: async name => { await java.spawnFakePlayer(name, stands[name]); await javaTicks(java, 5); },
      forget: async () => { await java.exec("function rel:forget"); await javaTicks(java, 2); },
      evaluate: async () => {
        await java.exec("function rel:check");
        await java.exec("setblock 2 -60 1 redstone_block"); await javaTicks(java, 5);
        await java.exec("setblock 2 -60 1 air"); await javaTicks(java, 5);
      },
      scores: async () => {
        const {scores} = await java.dump({scores: true});
        return Object.fromEntries((scores ?? []).map(row => [row.objective, Object.fromEntries(row.scores.map(({participant, score}) => [participant, score]))]));
      },
    });
  } finally { await java.stop(); }
  if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, JSON.stringify(results, null, 2) + "\n");
  else expect(results).toEqual(JSON.parse(readFileSync(golden, "utf8")));
});

it("finds the same players in the converted world, and reports only the block whose type is open", async () => {
  expect(existsSync(golden)).toBe(true);
  const {work, world, report} = await buildConvertedWorld(scenario, []);
  let pack: string | undefined, bds: BedrockServer | undefined;
  try {
    expect(report.datapacks.diagnostics).toEqual([]);
    expect(report.commands?.chains).toEqual([expect.objectContaining({status: "runtime", unresolved: [
      {at: {dimension: "minecraft:overworld", pos: [2, -60, 4]}, reason: "unsupported execute on target (stable Script API)"},
    ]})]);
    addRuntimeProbe(join(world, "behavior_packs", "je2be_init"));
    pack = createSimulatedPlayerPack([...players], true);
    const server = bds = await BedrockServer.start({world, worldSettings: "preserve", behaviorPacks: [pack], betaApis: true});
    await server.waitForLog(line => line.includes(INIT_LOG_MARK), 30_000, "init pack");
    await spawnSimulatedPlayers(server, [...players], true);
    const move = async (name: typeof players[number], id: string) => {
      const response = await server.exec(`execute in ${id} run tp ${name} ${stands[name].map((v, i) => i === 1 && id === "nether" ? 100 : v).join(" ")}`);
      expect(response.result?.successCount, JSON.stringify(response)).toBe(1);
      await waitBedrockTicks(server, 20);
    };
    for (const name of players) await move(name, "overworld");
    const results = await observe({
      ...bedrockConsole(server),
      click: async (name, button) => {
        // GameTest's right click has no playerInteractWithEntity event (#490), so the probe enters where the event does.
        if (button === "right") await probe(server, "interact", {name, tag: "pad"});
        else expect(await simulatedInput(server, {op: "attack", name, tag: "pad"})).toBe(true);
        await waitBedrockTicks(server, 5);
      },
      dimension: move,
      leave: async name => { await simulatedInput(server, {op: "disconnect", name}); await waitBedrockTicks(server, 20); },
    });
    const expected = JSON.parse(readFileSync(golden, "utf8")) as Observations;
    // A simulated player that joins again is a new player. The client probe covers it.
    delete expected["B joined again"];
    expect(results).toEqual(expected);
    expect(server.log.filter(line => line.includes("UNSUPPORTED"))).toEqual([]);
  } finally {
    await bds?.stop();
    if (pack) rmSync(pack, {recursive: true, force: true});
    rmSync(work, {recursive: true, force: true});
  }
});
