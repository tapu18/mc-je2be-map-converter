// 同じチャンクの常時実行のリピートが動く順（#1135・#1241）。Java は保存した block_ticks の並びで動く。Chunker の出力にはその予約がない。
// 置く順と座標順をずらし、block_ticks を並べ替えて再起動した Java とも比べる。
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync, gunzipSync, inflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { child, rewriteRegion, type NbtCompound } from "@je2be/core";
import { convertWorld, INIT_LOG_MARK } from "@je2be/converter";
import { BedrockServer } from "./bedrock.ts";
import { JavaServer } from "./java.ts";
import { paths, repoRoot } from "./paths.ts";
import { rewriteResources } from "./rewrite-resources.ts";
import { addRuntimeProbe, probeStorage } from "./runtime-probe.ts";
import { javaAction, javaTicks, observeBedrock, observeJava } from "./scenario/run.ts";
import type { NormalizedState, ScenarioCommandBlock } from "./scenario/types.ts";

const y = -58;
/** 番号 = x 座標の順。この順に置く。 */
const placed = [3, 1, 5, 2, 4];
/** block_ticks をこの順に並べ替える。置いた順・座標順・それらの逆順のどれとも違う。 */
const reordered = [2, 5, 4, 1, 3];
const chain = (x: number, z: number, commands: string[]): ScenarioCommandBlock[] => commands.map((command, i) =>
  ({ pos: [x, y, z + i], kind: i ? "chain" : "repeat", facing: "south", alwaysActive: true, command }));
const digits = (objective: string, n: number) => [
  `scoreboard players operation #digits ${objective} *= #10 ${objective}`,
  `scoreboard players add #digits ${objective} ${n}`,
  `scoreboard players operation #digits ${objective} %= #100000 ${objective}`,
];
/** どれもチャンク [1, 1] に収める。 */
const groups: Record<string, (n: number) => ScenarioCommandBlock[]> = {
  // 委譲した kill の成否を読むので、共有する状態がなくても tick のコマンドブロックの後に回る。
  deferred: (n) => chain(16 + 2 * n, 17, [
    "execute store success score #killed ord run kill @e[type=minecraft:armor_stand,tag=ord_nobody]",
    `execute if score #killed ord matches 0 run data modify storage ord:deferred trace append value {n:${n}}`,
  ]),
  immediate: (n) => chain(16 + 2 * n, 21, [`data modify storage ord:immediate trace append value {n:${n}}`]),
  // 直近5回の番号が10進の下5桁に残る。
  native: (n) => chain(16 + 2 * n, 24, digits("ord_native", n)),
  // 奇数番だけ storage に書くので即時のランタイム、偶数番は BE のまま。
  mixed: (n) => chain(16 + 2 * n, 28, [...n % 2 ? [`data modify storage ord:noise last set value ${n}`] : [], ...digits("ord_mixed", n)]),
};
/** 比較器が1本の成否を読むので、後に回せず警告になる組。別のチャンク [1, 2] に置く。 */
const fixed = [18, 20, 22].flatMap((x) => chain(x, 34, [`scoreboard players set #last ord_fixed ${x}`]));
const objectives = ["ord_native", "ord_mixed"];
const observe = { scores: objectives, storage: ["ord:deferred", "ord:immediate"] };

type Rounds = { deferred: string[]; immediate: string[]; native: string; mixed: string };
/** storage は1巡（全リピートが1回ずつ）ごとの番号の並び、native と mixed は最後の1巡。 */
function rounds(state: NormalizedState): Rounds {
  const trace = (id: string) => {
    const seen = (state.storage![id] as { trace: { n: number }[] }).trace.map(({ n }) => n);
    expect(seen.length % placed.length, `${id}: 巡の途中`).toBe(0);
    return Array.from({ length: seen.length / placed.length }, (_, i) => seen.slice(i * placed.length, (i + 1) * placed.length).join(""));
  };
  const last = (objective: string) => String(state.scores![objective]!["#digits"]);
  return { deferred: trace("ord:deferred"), immediate: trace("ord:immediate"), native: last("ord_native"), mixed: last("ord_mixed") };
}
const counts = (values: string[]) => Object.fromEntries([...new Set(values)].map((value) => [value, values.filter((other) => other === value).length]));

/** 保存したワールドの block_ticks を、各組とも `order` の順に並べ替える。 */
function reorderTicks(world: string, order: readonly number[]): void {
  const region = join(world, "dimensions/minecraft/overworld/region");
  let changed = 0;
  for (const name of readdirSync(region)) {
    const file = join(region, name);
    const out = rewriteRegion(new Uint8Array(readFileSync(file)), (kind, data) => kind === "gzip" ? gunzipSync(data) : inflateSync(data), (data) => deflateSync(data), (chunk) => {
      const ticks = child(chunk, "block_ticks");
      if (ticks?.type !== "list" || ticks.value.length !== placed.length * Object.keys(groups).length) return undefined;
      const rank = (tick: unknown) => order.indexOf((Number(child(tick as NbtCompound, "x")!.value) - 16) / 2);
      ticks.value.sort((a, b) => rank(a) - rank(b));
      changed++;
      return chunk;
    });
    if (out) writeFileSync(file, out);
  }
  if (changed !== 1) throw Error(`expected one chunk with the repeaters, found ${changed}`);
}

async function convertedOrder(javaWorld: string, work: string): Promise<Rounds> {
  const { chunker } = JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as { chunker: { version: string } };
  const world = join(work, "bedrock");
  const report = convertWorld(javaWorld, world, { java: paths.java, chunkerJar: join(paths.servers, "tools", `chunker-cli-${chunker.version}.jar`), rewrite: await rewriteResources() });
  const routes = new Set(report.commands!.chains.map(({ head, status, deferred }) => `${head.pos[2]} ${status}${deferred ? " deferred" : ""}`));
  // 状態を共有する組は、即時・BE のまま・混在とも後に回り、比較器が読む組だけが残って警告される。
  expect([...routes].sort()).toEqual(["17 runtime deferred", "21 runtime deferred", "24 runtime deferred", "28 runtime deferred", "34 native"]);
  expect(report.commands!.hazards.map(({ kind, state, at, related }) => [kind, state, [at, ...related!].map(({ pos }) => pos![0]).sort()]))
    .toEqual([["repeat_block_state", "score ord_fixed", [18, 20, 22]]]);
  addRuntimeProbe(join(world, "behavior_packs", "je2be_init"));
  const bds = await BedrockServer.start({ world, worldSettings: "preserve" });
  try {
    await bds.waitForLog((line) => line.includes(INIT_LOG_MARK), 30_000, "init pack");
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return rounds({ ...await observeBedrock(bds, { scores: observe.scores }), storage: await probeStorage(bds, observe.storage) });
  } finally { await bds.stop(); }
}

it("runs same-chunk repeaters in the saved block_ticks order", async () => {
  const work = mkdtempSync(join(tmpdir(), "je2be-repeat-order-"));
  let java = await JavaServer.start();
  try {
    const log: string[] = [];
    await java.exec("tick freeze");
    for (const run of [
      ...["ord", "ord_fixed", ...objectives].map((id) => `scoreboard objectives add ${id} dummy`),
      ...objectives.flatMap((id) => Object.entries({ "#digits": 0, "#10": 10, "#100000": 100000 }).map(([holder, value]) => `scoreboard players set ${holder} ${id} ${value}`)),
      ...["deferred", "immediate"].map((id) => `data modify storage ord:${id} trace set value []`),
    ]) await javaAction(java, { run }, log);
    for (const n of placed) for (const group of Object.values(groups)) await javaAction(java, { commandBlocks: group(n) }, log);
    await javaAction(java, { commandBlocks: fixed }, log);
    for (const run of [`setblock 18 ${y - 1} 33 minecraft:stone`, `setblock 18 ${y} 33 minecraft:comparator[facing=south]`]) await javaAction(java, { run }, log);
    await javaTicks(java, 3);
    const first = rounds(await observeJava(java, observe, log));
    cpSync(java.worldDirectory, join(work, "placed"), { recursive: true });
    await java.stop();
    cpSync(join(work, "placed"), join(work, "edited"), { recursive: true });
    reorderTicks(join(work, "edited"), reordered);
    java = await JavaServer.start({ world: join(work, "edited") });
    await java.exec("tick freeze");
    await javaTicks(java, 3);
    const second = rounds(await observeJava(java, observe, log));
    cpSync(java.worldDirectory, join(work, "reordered"), { recursive: true });
    await java.stop();
    console.log(`repeat-order java: ${JSON.stringify({ first, second })}`);

    const all = (order: readonly number[], ticks: number) => {
      const round = order.join("");
      return { deferred: Array(ticks).fill(round), immediate: Array(ticks).fill(round), native: round, mixed: round };
    };
    expect(first).toEqual(all(placed, 3));
    // 再起動した直後の、止める前の tick も含めて並べ替えた順で動く。
    const ticks = second.deferred.length;
    expect(ticks).toBeGreaterThan(3);
    expect({ ...second, deferred: second.deferred.slice(3), immediate: second.immediate.slice(3) }).toEqual(all(reordered, ticks - 3));

    // 記録は Java の続きに足されるため、Java で動いた分（最初の数巡）を除く。
    for (const [name, order, before] of [["placed", placed, 3], ["reordered", reordered, ticks]] as const) {
      const bedrock = await convertedOrder(join(work, name), mkdtempSync(join(work, "out-")));
      const ran = { deferred: bedrock.deferred.slice(before), immediate: bedrock.immediate.slice(before) };
      console.log(`repeat-order bedrock ${name}: want ${order.join("")} ${JSON.stringify({ deferred: counts(ran.deferred), immediate: counts(ran.immediate), native: bedrock.native, mixed: bedrock.mixed })}`);
      const round = order.join("");
      for (const seen of [ran.deferred, ran.immediate]) {
        expect(seen.length).toBeGreaterThan(10);
        expect(Object.keys(counts(seen))).toEqual([round]);
      }
      expect({ native: bedrock.native, mixed: bedrock.mixed }).toEqual({ native: round, mixed: round });
    }
  } finally {
    await java.stop();
    rmSync(work, { recursive: true, force: true });
  }
}, 600_000);
