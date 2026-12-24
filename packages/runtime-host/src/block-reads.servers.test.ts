import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BedrockServer, paths } from "@je2be/bridge";
import { writeInitPack } from "@je2be/converter";
import { CommandParser, toCommandIR } from "@je2be/core";
import { expect, it } from "vitest";
import { jsonLines, waitForLog } from "../../bridge/src/poc-kit.ts";

// Within a tick the runtime reads a container once (#1320). Each write below follows reads of the same block in the
// same tick, so a kept value would show.
const a = "4 100 4", b = "6 100 4";
const count = (at: string) => `data get block ${at} Items[0].count`;
const steps: (string | [java: string, bedrock: string])[] = [
  count(a), count(b), `execute in minecraft:the_nether run ${count(a)}`, count(a),
  `data modify block ${a} Items[0].count set value 5`, count(a), count(b), `execute in minecraft:the_nether run ${count(a)}`,
  `execute if block ${a} minecraft:barrel{Items:[{id:"minecraft:stick",count:5}]}`,
  `execute if block ${a} minecraft:barrel{Items:[{id:"minecraft:stick",count:5}]} run data modify block ${a} Items[{id:"minecraft:stick"}].Slot set value 9`,
  `execute if data block ${a} Items[{Slot:0b}]`, `execute if data block ${a} Items[{Slot:9b}]`,
  `execute store result block ${a} Items[0].count int 1 run ${count(b)}`, count(a),
  `item replace block ${a} container.0 with minecraft:stick 7`, count(a),
  `data modify block ${a} Items[0] set from block ${b} Items[0]`, count(a), count(b),
  [`setblock ${a} minecraft:stone`, `setblock ${a} stone`], `execute if block ${a} minecraft:barrel`, `execute if block ${a} minecraft:stone`, count(a),
  [`clone ${b} ${b} ${a}`, `clone ${b} ${b} ${a}`], `execute if block ${a} minecraft:barrel`, count(a),
  "place", count(a),
];

it("reads new block data in BDS after each write in the same tick", async () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")), {textFormat: "snbt"});
  const lines = steps.map(step => {
    if (step === "place") return step;
    const source = typeof step === "string" ? step : step[0], parsed = parser.parse(source);
    if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
    return toCommandIR(source, parsed.nodes);
  });
  const wire = JSON.stringify(lines, (_key, value) => value instanceof Map ? {entries: [...value]} : value);
  const root = mkdtempSync(join(tmpdir(), "je2be-block-reads-"));
  try {
    writeInitPack(root);
    const pack = join(root, "behavior_packs", "je2be_init"), main = join(pack, "scripts", "main.js");
    renameSync(main, join(pack, "scripts", "runtime.js"));
    writeFileSync(main, `
import { ItemStack, system, world } from "@minecraft/server";
import { RuntimeSession } from "./runtime.js";
const lines = JSON.parse(${JSON.stringify(wire)}, (_key, value) => Array.isArray(value?.entries) ? new Map(value.entries) : value);
const native = new Map(${JSON.stringify(steps.filter(step => typeof step !== "string"))});
const at = {x: 4, y: 100, z: 4};
system.afterEvents.scriptEventReceive.subscribe(({id}) => {
  if (id !== "je2be:block_reads") return;
  try {
    const slots = (dimension, pos) => world.getDimension(dimension).getBlock(pos).getComponent("minecraft:inventory").container;
    for (const [dimension, pos, amount] of [["overworld", at, 1], ["overworld", {...at, x: 6}, 2], ["nether", at, 3]]) {
      world.getDimension(dimension).setBlockType(pos, "minecraft:barrel");
      slots(dimension, pos).setItem(0, new ItemStack("minecraft:stick", amount));
    }
    const runtime = new RuntimeSession(undefined, source => native.has(source) ? {command: native.get(source), completion: "synchronous"} : undefined, {
      itemIds: [["minecraft:stick", "minecraft:stick"]],
      blockStates: {"minecraft:barrel": [[{}, "minecraft:barrel", {}]], "minecraft:stone": [[{}, "minecraft:stone", {}]]},
    });
    const compound = entries => ({type: "compound", value: new Map(Object.entries(entries))});
    const place = () => runtime.state.host.placeContainer("minecraft:overworld", [4, 100, 4], {id: "minecraft:barrel", states: {}, mode: "replace",
      nbt: compound({Items: {type: "list", elementType: "compound", value: [compound({Slot: {type: "byte", value: 0}, id: {type: "string", value: "minecraft:stick"}, count: {type: "int", value: 8}})]}})}, "snbt");
    const run = ir => {
      if (ir === "place") return place();
      const result = runtime.execute(ir);
      if (result.status !== "executed") throw Error(JSON.stringify(result));
      return result.core;
    };
    const value = result => result.success ? result.result : result.error.startsWith("unsupported") ? result.error : false;
    runtime.beginTick();
    const report = {results: lines.map(ir => value(run(ir)))};
    runtime.endTick();
    // Between ticks anything may change the container.
    slots("overworld", at).setItem(0, new ItemStack("minecraft:stick", 12));
    runtime.beginTick();
    report.next = value(run(lines[0]));
    runtime.endTick();
    console.warn("BLOCK_READS " + JSON.stringify(report));
  } catch (error) { console.warn("BLOCK_READS " + JSON.stringify({error: String(error), stack: error.stack})); }
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack]});
    try {
      for (const dimension of ["overworld", "nether"] as const) {
        expect((await bds.exec(`tickingarea add 0 100 0 15 100 15 block_reads_${dimension}`, dimension)).result?.successCount).toBe(1);
        await expect.poll(async () => (await bds.request<boolean>("loaded", {pos: [4, 100, 4], dimension})).result, {timeout: 30_000}).toBe(true);
      }
      bds.console("scriptevent je2be:block_reads");
      await waitForLog(bds.log, line => line.includes("BLOCK_READS ")).catch(() => { throw Error(bds.log.join("\n")); });
      const [report] = jsonLines<{results?: unknown[]; next?: unknown; error?: string}>(bds.log, "BLOCK_READS");
      expect(report!.error).toBeUndefined();
      expect(steps.map((step, i) => [step, report!.results![i]])).toEqual([
        1, 2, 3, 1,
        1, 5, 2, 3,
        1, 1, false, 1,
        2, 2,
        1, 7,
        1, 2, 2,
        1, false, 1, false,
        1, 1, 2,
        1, 8,
      ].map((result, i) => [steps[i], result]));
      expect(report!.next).toBe(12);
    } finally { await bds.stop(); }
  } finally { rmSync(root, {recursive: true, force: true}); }
});
