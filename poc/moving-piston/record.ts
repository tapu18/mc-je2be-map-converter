// #1420: ピストンが動く間に見える値を、Java の tick 関数と BDS のスクリプトから毎 tick 記録する。
// 使い方: node poc/moving-piston/record.ts [java|1.20.4|26.2|bedrock|identify]（省略すると全部。版は oldVersions のどれかで、npm run setup:grammars -- <版> が必要）
// results.<版>.json の1行が1つの配置と位置。値の並びは tick 0 から順で、続けて同じ値は [値, 回数] にまとめる。
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { BedrockServer } from "@je2be/bridge";
import { buildMcstructure, DEFAULT_BLOCK_VERSION, nbt } from "@je2be/core";
import { paths } from "../../packages/bridge/src/paths.ts";
import { jsonLines, writeStructure } from "../../packages/bridge/src/poc-kit.ts";
import { loadScenarioDatapack, startScenarioJava, type ScenarioJavaVersion } from "../../packages/bridge/src/scenario/datapack.ts";
import { javaTicks } from "../../packages/bridge/src/scenario/run-java.ts";
import { acquireServerTestLock } from "../../packages/bridge/src/server-test-lock.ts";
import { cases, identified, referenceOffset, TICKS } from "./cases.ts";

const here = dirname(fileURLToPath(import.meta.url));
const runs = (values: unknown[]) => values.reduce<[unknown, number][]>((out, value) => {
  const last = out.at(-1);
  if (last && JSON.stringify(last[0]) === JSON.stringify(value)) last[1]++; else out.push([value, 1]);
  return out;
}, []);
const save = (name: string, rows: unknown[]) => writeFileSync(join(here, `results.${name}.json`), `[\n${rows.map(row => "  " + JSON.stringify(row)).join(",\n")}\n]\n`);

async function recordJava(name: string, version?: ScenarioJavaVersion) {
  const known = ["air", "iron_block", "gold_block", "slime_block", "red_carpet", "obsidian", "piston", "sticky_piston", "piston_head"];
  const probe = cases.flatMap((item, c) => item.cells.flatMap((cell, i) => {
    const at = cell.at.join(" "), key = `log[-1].c${c}_${i}`;
    return [...known.map(id => `execute if block ${at} ${id} run data modify storage p:s ${key} set value "${id}"`),
      `execute if block ${at} moving_piston run data modify storage p:s ${key} set from block ${at}`];
  }));
  const at = (tick: number, on: boolean) => cases.filter(item => (on ? item.on : item.off) === tick)
    .map(item => `execute if score t p matches ${tick} run setblock ${item.power.join(" ")} ${on ? "redstone_block" : "air"}`);
  const datapack = {
    functions: {"p:tick": ["scoreboard players add t p 1", "data modify storage p:s log append value {}", ...probe,
      ...Array.from({length: TICKS}, (_, tick) => [...at(tick, true), ...at(tick, false)]).flat()]},
    functionTags: {"minecraft:tick": {values: ["p:tick"]}},
  };
  const java = await startScenarioJava(datapack, version);
  try {
    // 1.20.4 の tick コマンドは 1.20.3 で入った
    await java.exec("tick freeze");
    await java.exec("scoreboard objectives add p dummy");
    await java.exec("scoreboard players set t p -1");
    await java.exec("data modify storage p:s log set value []");
    for (const item of cases) {
      await java.exec(`setblock ${item.base.join(" ")} ${item.sticky ? "sticky_piston" : "piston"}[facing=${item.facing}]`);
      for (const block of item.blocks) await java.exec(`setblock ${block.at.join(" ")} ${block.id}`);
    }
    await loadScenarioDatapack(java, datapack, [], version);
    await javaTicks(java, TICKS);
    const {log} = (await java.dump({storage: true})).storage!["p:s"] as {log: Record<string, unknown>[]};
    // storage の書き出しは数値の型を落とすので、型は1か所の応答の文字列で残す
    const typed = await java.exec(`data get storage p:s log[${log.findIndex(row => typeof row.c1_2 === "object")}].c1_2`);
    save(name, [{name: cases[1]!.name, cell: "2", snbt: typed.slice(typed.indexOf("{"))}, ...cases.flatMap((item, c) => item.cells.map((cell, i) => ({name: item.name, cell: cell.name, seen: runs(log.map(row => row[`c${c}_${i}`] ?? null))})))]);
  } finally { await java.stop(); }
}

/** スクリプトを BDS で動かし、`prefix` の行に `{"kind":"end"}` が出るまでのログを返す */
async function runBedrock(entry: string, prefix: string, prepare?: (pack: string) => void): Promise<string[]> {
  const pack = mkdtempSync(join(tmpdir(), "je2be-moving-piston-"));
  try {
    cpSync(join(here, "pack"), pack, {recursive: true});
    prepare?.(pack);
    await build({entryPoints: [join(here, `${entry}.ts`)], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/*"]});
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 63, 63]});
    try {
      bds.console(`scriptevent probe:${entry} go`);
      await bds.waitForLog(line => line.includes(`${prefix} {"kind":"end"`), 30_000, "end");
      return [...bds.log];
    } finally { await bds.stop(); }
  } finally { rmSync(pack, {recursive: true, force: true}); }
}

async function recordBedrock() {
  const log = await runBedrock("probe", "PISTON");
  const rows = jsonLines<{kind: string; tick: number; name: string; isExpanding: boolean; piston: unknown; cells: Record<string, string>}>(log, "PISTON");
  save("bedrock", cases.flatMap(({name, cells}) => {
    const mine = rows.filter(row => row.name === name), ticks = mine.filter(row => row.kind === "tick");
    return [
      ...cells.map(cell => ({name, cell: cell.name, seen: runs(ticks.map(row => row.cells[cell.name]))})),
      {name, piston: runs(ticks.map(row => row.piston))},
      ...mine.filter(row => row.kind === "event").map(({kind: _, ...row}) => ({name, event: row})),
    ];
  }));
}

async function recordIdentify() {
  const state = (name: string, states: Record<string, string | number | boolean> = {}) => nbt.compound({name: nbt.string("minecraft:" + name), version: nbt.int(DEFAULT_BLOCK_VERSION),
    states: nbt.compound(Object.fromEntries(Object.entries(states).map(([key, value]) => [key, typeof value === "string" ? nbt.string(value) : nbt.int(Number(value))])))});
  const [x, y, z] = referenceOffset;
  const log = await runBedrock("identify", "IDENTIFY", pack => {
    for (const [i, [id, states]] of identified.entries()) for (const expanding of [0, 1]) writeStructure(pack, `ref_${i}_${expanding}`, buildMcstructure({size: [1, 1, 1], blocks: [{pos: [0, 0, 0], name: "minecraft:moving_block",
      blockEntity: nbt.compound({id: nbt.string("MovingBlock"), isMovable: nbt.byte(1), expanding: nbt.byte(expanding), movingBlock: state(id, states), movingBlockExtra: state("air"),
        pistonPosX: nbt.int(x), pistonPosY: nbt.int(y), pistonPosZ: nbt.int(z)})}]}));
  });
  save("identify", jsonLines(log, "IDENTIFY").slice(0, -1));
}

/** `facing` の型と `blockState` の形が変わった境目の前後 */
const oldVersions = ["1.20.4", "1.21.4", "1.21.5", "26.2"];
const only = process.argv[2];
const release = await acquireServerTestLock();
try {
  if (!only || only === "java") await recordJava("java");
  for (const version of oldVersions) if (!only || only === version) {
    const grammar = JSON.parse(readFileSync(join(paths.servers, `grammars/${version}/grammar.json`), "utf8")) as Pick<ScenarioJavaVersion, "packFormat" | "packMinor"> & {source: Pick<ScenarioJavaVersion, "functionDirectory">};
    await recordJava(`java.${version}`, {runtime: {java: paths.java, serverDirectory: join(paths.servers, `grammars/${version}/server`)}, packFormat: grammar.packFormat, packMinor: grammar.packMinor, functionDirectory: grammar.source.functionDirectory});
  }
  if (!only || only === "bedrock") await recordBedrock();
  if (!only || only === "identify") await recordIdentify();
} finally { release(); }
