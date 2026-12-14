// 区画1の鉄扉とレバーは、BE の状態から Java の全状態を一意に戻せない（#508）。
// BDS に置いた状態を読み、成功条件に要る状態だけで Java の記録と照合できること、BE の状態が違えば差分になることを確かめる。
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { MappingTables } from "@je2be/core";
import { BedrockServer } from "../bedrock.ts";
import { geyserBlockMapper } from "../playtest.ts";
import { rewriteResources } from "../rewrite-resources.ts";
import { assessComparison } from "../scenario/compare.ts";
import { observeBedrock } from "../scenario/run.ts";
import type { BedrockBlockMapper } from "../scenario/normalize.ts";
import type { NormalizedState, Vec3 } from "../scenario/types.ts";
import { blockRooms } from "./blocks.ts";
import type { Checkpoint } from "./run.ts";

const room = blockRooms[0]!;
const recorded = JSON.parse(readFileSync(new URL("./blocks.java.json", import.meta.url), "utf8")) as
  [{ checkpoints: { id: string; state: NormalizedState }[] }];
const checkpoints = [room.start, ...room.steps.flatMap((s) => "checkpoint" in s ? [s.checkpoint] : [])];

/** 区画1の観測のうち、指定した座標のブロックの必須観測だけを取り出す */
function blockCheck(id: string, positions: Vec3[]) {
  const checkpoint = checkpoints.find((c) => c.id === id) as Checkpoint;
  const keys = positions.map((p) => p.join(","));
  const required = checkpoint.required.filter((path) => keys.some((k) => path.startsWith(`blocks.${k}.`)));
  const java = recorded[0].checkpoints.find((c) => c.id === id)!.state;
  return { required, java: { blocks: Object.fromEntries(keys.map((k) => [k, java.blocks![k]!])) } };
}

let bds: BedrockServer;
let mapBlock: BedrockBlockMapper;
beforeAll(async () => {
  const { mappingsJson } = await rewriteResources();
  mapBlock = geyserBlockMapper(JSON.parse(readFileSync(mappingsJson, "utf8")) as MappingTables);
  bds = await BedrockServer.start();
}, 600_000);
afterAll(async () => { await bds?.stop(); });

async function place(pos: Vec3, block: string): Promise<void> {
  const result = await bds.exec(`setblock ${pos.join(" ")} ${block}`);
  if (!result.ok || result.result?.successCount !== 1) throw new Error(`setblock ${pos.join(" ")} ${block}: ${JSON.stringify(result)}`);
}

const observe = (positions: Vec3[]) => observeBedrock(bds, { blocks: positions.map((from) => ({ from })) }, mapBlock);

it("compares the iron door half and open state of room 1 and reports a different open state", async () => {
  const { required, java } = blockCheck("1-before-button", room.doorPositions);
  expect(required).toEqual(room.doorPositions.flatMap((p) => [`blocks.${p.join(",")}.half`, `blocks.${p.join(",")}.open`]));
  const door = (upper: boolean, open: boolean) =>
    `iron_door ["door_hinge_bit"=false,"minecraft:cardinal_direction"="south","open_bit"=${open},"upper_block_bit"=${upper}]`;
  const [lower, upper] = room.doorPositions as [Vec3, Vec3];

  // 実際の区画と同じく床を置く。BDS 1.26.70 は床のないドアを置き換えると壊す（#850）
  await place([lower[0], lower[1] - 1, lower[2]], "stone");
  // BE は下半分を置くと上半分も置く（上半分の setblock は変化なしで 0 件になる）。どちらの半分も観測で確かめる
  await place(lower, door(false, false));
  await bds.exec(`setblock ${upper.join(" ")} ${door(true, false)}`);
  const closed = await observe(room.doorPositions);
  console.log(`BE door: ${JSON.stringify(closed.blocks)}`);
  const same = assessComparison(java, closed, required);
  expect(same).toMatchObject({ passed: true, diffs: [] });
  expect(same.checks.map((c) => c.status)).toEqual(required.map(() => "matched"));
  // 扉の powered は BE の状態に現れないので、比べられない状態として残る
  expect(same.incomparable).toEqual([...room.doorPositions].sort((a, b) => a.join().localeCompare(b.join())).map((p) => expect.stringMatching(new RegExp(`^blocks\\.${p.join(",")}: .*\\(not comparable: powered\\)$`))));

  await place(lower, door(false, true));
  await bds.exec(`setblock ${upper.join(" ")} ${door(true, true)}`);
  const opened = assessComparison(java, await observe(room.doorPositions), required);
  console.log(`BE door opened: ${JSON.stringify(opened.diffs)}`);
  // 候補がそろって Java と同じ half は一致とし、open だけを different にする（#695）
  expect(opened).toMatchObject({ passed: false, required: { matched: 2, different: 2 } });
  expect(opened.checks.map((c) => c.status)).toEqual(required.map((path) => path.endsWith(".half") ? "matched" : "different"));
  expect(opened.diffs.map((d) => d.path).sort()).toEqual(room.doorPositions.map((p) => `blocks.${p.join(",")}`).sort());
});

it("compares the lever power of room 1 and reports a lever in the other position", async () => {
  const levers = room.levers as [Vec3, Vec3];
  const { required, java } = blockCheck("1-wrong-lever", levers);
  expect(required).toEqual(levers.map((p) => `blocks.${p.join(",")}.powered`));
  expect(Object.values(java.blocks)).toEqual(["minecraft:lever[face=floor,facing=north,powered=false]", "minecraft:lever[face=floor,facing=north,powered=true]"]);
  const lever = (on: boolean) => `lever ["lever_direction"="up_north_south","open_bit"=${on}]`;

  await place(levers[0], lever(false));
  await place(levers[1], lever(true));
  const same = assessComparison(java, await observe(levers), required);
  console.log(`BE lever: ${JSON.stringify(same.incomparable)}`);
  expect(same).toMatchObject({ passed: true, diffs: [] });
  // BE の up_north_south は北向きと南向きを区別しないため、向きは Java と同じと仮定して電源を比べる
  expect(same.checks).toEqual(required.map((path) => ({ path, status: "matched", assumed: ["facing"] })));
  expect(same.incomparable).toEqual([...levers].sort((a, b) => a.join().localeCompare(b.join())).map((p) => expect.stringMatching(new RegExp(`^blocks\\.${p.join(",")}: .*\\(not comparable: facing,powered\\)$`))));

  await place(levers[0], lever(true));
  await place(levers[1], lever(false));
  const swapped = assessComparison(java, await observe(levers), required);
  expect(swapped).toMatchObject({ passed: false, required: { different: 2 } });
  expect(swapped.diffs.map((d) => d.path).sort()).toEqual(levers.map((p) => `blocks.${p.join(",")}`).sort());
});
