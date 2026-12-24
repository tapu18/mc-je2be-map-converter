import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths, rewriteResources } from "@je2be/bridge";
import { convertWorld, fixedJavaVersion, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { loadScenarioDatapack, startScenarioJava } from "../../bridge/src/scenario/datapack.ts";
import { signLines } from "../../bridge/src/scenario/runtime-host/sign-click.ts";
import { withBot } from "../../../poc/tellraw-click/java-client.ts";

// #1348: a click runs the commands of the side that the player faces after a command only turned the sign.
const config = JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8")) as {chunker: {version: string}};
const chunkerJar = join(paths.servers, "tools", `chunker-cli-${config.chunker.version}.jar`);
const y = -60, z = 5, bot = "SignProbe";
type Side = "front" | "back";
/** Signs of the saved world, the command that turns each (`@` is the position), the player's offset and Java's sides before and after. */
const signs: {from: string; turn?: string; player?: [number, number]; sides: [Side, Side]}[] = [
  {from: "oak_sign[rotation=0]", turn: "setblock @ oak_sign[rotation=8]", sides: ["front", "back"]},
  {from: "oak_sign[rotation=8]", turn: "fill @ @ oak_sign[rotation=0]", sides: ["back", "front"]},
  {from: "oak_wall_sign[facing=south]", turn: "setblock @ oak_wall_sign[facing=north]", sides: ["front", "back"]},
  // Beside the block, between the plates of both facings: the center of the sign decides, not only its direction.
  {from: "oak_wall_sign[facing=north]", turn: "fill @ @ oak_wall_sign[facing=south]", player: [2, 0.3], sides: ["front", "front"]},
  {from: "oak_hanging_sign[attached=false,rotation=0]", turn: "setblock @ oak_hanging_sign[attached=false,rotation=8]", sides: ["front", "back"]},
  {from: "oak_hanging_sign[attached=true,rotation=8]", turn: "fill @ @ oak_hanging_sign[attached=true,rotation=1]", sides: ["back", "front"]},
  {from: "oak_wall_hanging_sign[facing=south]", turn: "setblock @ oak_wall_hanging_sign[facing=north]", sides: ["front", "back"]},
  // Signs as the terrain converter writes them. South of a sign with rotation 3 is its front.
  {from: "oak_hanging_sign[attached=false,rotation=3]", sides: ["front", "front"]},
  {from: "oak_hanging_sign[attached=true,rotation=3]", sides: ["front", "front"]},
  {from: "oak_hanging_sign[attached=false,rotation=8]", sides: ["back", "back"]},
];
const xOf = (index: number) => 2 + 4 * index;
const at = (index: number) => `${xOf(index)} ${y} ${z}`;
const playerAt = (index: number) => { const [dx, dz] = signs[index]!.player ?? [0.5, 3.5]; return [xOf(index) + dx, y, z + dz] as const; };
const expected = [0, 1].map(round => signs.map(({sides}) => sides[round] === "front" ? 1 : 2));
const click = (score: number) => signLines([{text: "a", click_event: {action: "run_command", command: `/scoreboard players set #side side ${score}`}}]);

it("runs the side that Java runs after a command turned a sign", async () => {
  await setupJavaGrammar(javaGrammarSources().find(source => source.version === fixedJavaVersion)!);
  const work = mkdtempSync(join(tmpdir(), "je2be-sign-turn-"));
  try {
    const datapack = {functions: {"probe:turn": signs.flatMap(({turn}, index) => turn ? [turn.replaceAll("@", at(index))] : [])}};
    const place = signs.map(({from}, index) => `setblock ${at(index)} ${from}{allow_op_features:1b,front_text:{messages:${click(1)}},back_text:{messages:${click(2)}}}`);
    const java = await startScenarioJava(datapack);
    try {
      const run = (command: string) => java.exec(command);
      await run("scoreboard objectives add side dummy");
      await run("scoreboard players set #side side 0");
      await loadScenarioDatapack(java, datapack, []);
      // Support for the hanging and wall signs. Nothing else, or it would push the player beside a sign away.
      for (const [index, {from}] of signs.entries()) if (from.startsWith("oak_hanging_sign")) await run(`setblock ${xOf(index)} ${y + 1} ${z} stone`);
      for (const side of [-1, 1]) for (const index of [2, 3]) await run(`setblock ${xOf(index)} ${y} ${z + side} stone`);
      for (const command of place) expect(await run(command), command).toContain("Changed the block");
      const rounds: number[][] = [];
      await withBot(java, bot, undefined, async client => {
        for (let round = 0; round < 2; round++) {
          if (round) expect(await run("function probe:turn")).toContain("Running function");
          const sides: number[] = [];
          for (const index of signs.keys()) {
            await run("scoreboard players set #side side 0");
            await run(`tp ${bot} ${playerAt(index).join(" ")} 180 0`);
            await java.waitGameTicks(2);
            const ack = client.acknowledged;
            client.useItemOn([xOf(index), y, z], 3);
            await expect.poll(() => client.acknowledged > ack).toBe(true);
            await java.waitGameTicks(2);
            sides.push(Number(/has (-?\d+)/.exec(await run("scoreboard players get #side side"))?.[1]));
          }
          rounds.push(sides);
        }
      });
      expect(rounds).toEqual(expected);
      // The world to convert has the signs before the turn.
      for (const [index, command] of place.entries()) {
        await run(`setblock ${at(index)} air`);
        await run(command);
      }
      await run("scoreboard players set #side side 0");
    } finally { await java.stop(); }

    const converted = join(work, "converted");
    convertWorld(java.worldDirectory, converted, {java: paths.java, chunkerJar, rewrite: await rewriteResources()});
    const pack = join(converted, "behavior_packs/je2be_init");
    const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules[0].entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts/probe.js"), `
import { Direction, GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import * as main from "./main.js";
const signs = ${JSON.stringify(signs.map((_, index) => ({at: {x: xOf(index), y, z}, player: playerAt(index)})))};
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id !== "probe:turn") return;
 try {
  const dim = world.getDimension("overworld");
  for (let i = 0; i < 400 && !(main.session && signs.every(({at}) => dim.getBlock(at))); i++) await system.waitTicks(1);
  const session = main.session;
  if (!session) throw Error("runtime session did not start");
  const states = () => signs.map(({at}) => { const {typeId, permutation} = dim.getBlock(at); return typeId+JSON.stringify(permutation.getAllStates()); });
  const p = spawnSimulatedPlayer({dimension: dim, x: 0.5, y: ${y}, z: 8.5}, "${bot}", GameMode.Survival);
  await system.waitTicks(5);
  const rounds = [], blocks = [];
  for (let round = 0; round < 2; round++) {
   if (round) {
    const id = "probe:turn", turned = session.execute({source: "function "+id, context: [], command: {name: "function", nodes: [{kind: "argument", name: "name", parser: "minecraft:function", start: 9, end: 9+id.length, value: {kind: "resource", id, tag: false}}]}});
    if (turned.status !== "executed") throw Error("turn failed "+JSON.stringify(turned));
   }
   blocks.push(states());
   const sides = [];
   for (const {at, player: [x, y, z]} of signs) {
    dim.runCommand("scoreboard players set #side side 0");
    p.teleport({x, y, z}, {rotation: {x: 0, y: 180}});
    await system.waitTicks(10);
    p.useItemOnBlock(new ItemStack("minecraft:stick"), at, Direction.South, {x: 0.5, y: 0.5, z: 0.5});
    await system.waitTicks(3);
    sides.push(session.state.scores.get("#side", "side") ?? 0);
   }
   rounds.push(sides);
  }
  console.warn("TURN_RESULT "+JSON.stringify({rounds, blocks}));
 } catch (e) { console.warn("TURN_ERROR "+e+e.stack); }
});
`);
    const bds = await BedrockServer.start({world: converted, betaApis: true, worldSettings: "preserve"});
    try {
      await bds.exec("tickingarea add 0 0 0 47 0 15 turn_probe");
      bds.console("scriptevent probe:turn run");
      const line = await bds.waitForLog(l => /TURN_(RESULT|ERROR)/.test(l), 90_000, "turned signs");
      expect(line).not.toContain("TURN_ERROR");
      const result = JSON.parse(line.split("TURN_RESULT ")[1]!) as {rounds: number[][]; blocks: string[][]};
      expect(result.rounds, JSON.stringify(result.blocks, null, 1)).toEqual(expected);
    } finally { await bds.stop(); }
  } finally { rmSync(work, {recursive: true, force: true}); }
}, 240_000);
