// 同じ容器を 1 tick に何度も読むデータパックの、読み取りと runTick の時間を BDS で測る（#1320）。
//   npm run build:runtime-host && node tools/measure-block-reads.ts [回数] [比べるランタイムの main.js]
// 2 つ目の引数に別のコミットで作った packages/runtime-host/pack/scripts/main.js を渡すと、交互に測る。
// 6 個の樽を、NBT 付きの `execute if block … run data modify block …` で 1 tick に 270 回読む。同じ数の行は、ブロックの
// 種類が違うので NBT を読まずに終わる。2 行だけが一致し、樽の中のアイテムを別のスロットへ動かして戻す。
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BedrockServer, paths } from "../packages/bridge/src/index.ts";
import { jsonLines, waitForLog } from "../packages/bridge/src/poc-kit.ts";
import { acquireServerTestLock } from "../packages/bridge/src/server-test-lock.ts";
import { RUNTIME_HOST_BUNDLE, writeInitPack } from "../packages/converter/src/init-pack-writer.ts";
import { CommandParser, serializeCommandIR, toCommandIR, type ItemMapping } from "../packages/core/src/index.ts";

const warmup = 40, ticks = 200;
const barrels = [0, 1, 2, 3, 4, 5].map(i => `${2 + 2 * i} 100 4`);
const items = ["stick", "paper", "apple", "bone", "coal", "flint", "string", "feather", "brick"];
const line = (at: string, block: string, item: string, slot: number, next: number) =>
  `execute if block ${at} minecraft:${block}{Items:[{id:"minecraft:${item}",count:1,Slot:${slot}b}]} run data modify block ${at} Items[{id:"minecraft:${item}"}].Slot set value ${next}b`;
const lines = barrels.flatMap((at, barrel) => Array.from({length: 45}, (_, i) => {
  // The first barrel's stick moves to slot 20 and back; no other line finds its item in the slot it names.
  const [slot, next] = barrel === 0 && i === 0 ? [0, 20] : barrel === 0 && i === 9 ? [20, 0] : [21 + i % 5, 0];
  return [line(at, "barrel", items[i % 9]!, slot, next), line(at, "hopper", items[i % 9]!, slot, next)];
}).flat());

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")), {textFormat: "snbt"});
const compiled = lines.map(source => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
  return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(source, parsed.nodes)});
});

const probe = `
import { system } from "@minecraft/server";
import { probeHooks, session } from "./runtime.js";
const names = ["readBlockNbt", "readBlockCandidates", "editBlockNbt"], runs = [], ops = Object.fromEntries(names.map(name => [name, []]));
let start = 0, timed = false, ticks = -${warmup}, now = {}, ready = false;
system.afterEvents.scriptEventReceive.subscribe(({id}) => { if (id === "je2be:cost_ready") ready = true; });
probeHooks.tick = {
  runStart() {
    if (!timed) for (const name of names) {
      const host = session.state.host, run = host[name];
      host[name] = (...args) => {
        const from = Date.now();
        try { return run(...args); } finally { now[name][0] += Date.now() - from; now[name][1]++; }
      };
    }
    timed = true;
    now = Object.fromEntries(names.map(name => [name, [0, 0]]));
    start = Date.now();
  },
  runEnd() {
    const ms = Date.now() - start;
    if (!ready || ++ticks <= 0 || ticks > ${ticks}) return;
    runs.push(ms);
    for (const name of names) ops[name].push(now[name]);
    if (ticks < ${ticks}) return;
    const mean = (rows, i) => Math.round(rows.reduce((sum, row) => sum + row[i], 0) / rows.length * 100) / 100;
    runs.sort((a, b) => a - b);
    console.warn("BLOCK_READ_COST " + JSON.stringify({median: runs[${ticks / 2}], p95: runs[${Math.floor(ticks * 0.95)}], ...Object.fromEntries(names.map(name => [name, {ms: mean(ops[name], 0), calls: mean(ops[name], 1)}]))}));
  },
  committed() {},
};
`;

const release = await acquireServerTestLock();
try {
  const current = readFileSync(RUNTIME_HOST_BUNDLE, "utf8"), other = process.argv[3];
  const bundles = [...(other ? [[other, readFileSync(other, "utf8")] as const] : []), ["current", current] as const];
  for (let run = 0; run < Number(process.argv[2] ?? 3); run++) for (const [name, bundle] of bundles) {
    const root = mkdtempSync(join(tmpdir(), "je2be-block-read-cost-"));
    try {
      writeInitPack(root, {
        items: (JSON.parse(readFileSync(paths.mappings, "utf8")) as {items: ItemMapping[]}).items,
        blockStates: {"minecraft:barrel": [[{}, "minecraft:barrel", {}]]},
        datapacks: {schemaVersion: 1, packs: [{functions: {"cost:tick": compiled}, tags: {"minecraft:tick": {values: ["cost:tick"]}}}]},
      });
      const pack = join(root, "behavior_packs", "je2be_init"), main = join(pack, "scripts", "main.js");
      // The pack's script is the bundle followed by the pack's data.
      writeFileSync(join(pack, "scripts", "runtime.js"), bundle + readFileSync(main, "utf8").slice(current.length));
      writeFileSync(main, probe);
      const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 15, 15]});
      try {
        for (const at of barrels) {
          await bds.exec(`setblock ${at} barrel`);
          for (const [slot, item] of items.entries()) await bds.exec(`replaceitem block ${at} slot.container ${slot} ${item} 1`);
        }
        bds.console("scriptevent je2be:cost_ready");
        await waitForLog(bds.log, text => text.includes("BLOCK_READ_COST "), 60_000).catch(() => { throw Error(bds.log.slice(-20).join("\n")); });
        console.log(name, JSON.stringify(jsonLines(bds.log, "BLOCK_READ_COST")[0]));
      } finally { await bds.stop(); }
    } finally { rmSync(root, {recursive: true, force: true}); }
  }
} finally { release(); }
