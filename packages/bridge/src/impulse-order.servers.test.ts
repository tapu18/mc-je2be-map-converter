// 同じ入力で同じ tick に起動するインパルスのコマンドブロックの実行順（#722）。
// 入力の6方向（西・東・下・上・北・南）にインパルスを置き、各インパルスが連番を取ってチェーンで自分の名前に記録する。
// 置く順（南から）と座標順（西・下・北・南・上・東）は、隣接更新の順（西・東・下・上・北・南）と違う並びにしてある。
import { expect, it } from "vitest";
import { JavaServer } from "./java.ts";
import { bedrockButton, javaButton, type PlaytestButton } from "./playtest.ts";
import { javaAction, javaTicks, runBedrock, runJava } from "./scenario/run.ts";
import type { Action, Facing, Scenario, ScenarioCommandBlock, Vec3 } from "./scenario/types.ts";

const directions: [string, Facing, Vec3][] = [
  ["W", "west", [-1, 0, 0]], ["E", "east", [1, 0, 0]], ["D", "down", [0, -1, 0]],
  ["U", "up", [0, 1, 0]], ["N", "north", [0, 0, -1]], ["S", "south", [0, 0, 1]],
];
const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

/** 入力の隣（around の向き）にインパルス、その先にチェーンを置く。名前は prefix + 向き */
function recorders(prefix: string, center: Vec3, around: typeof directions, seq: string): ScenarioCommandBlock[] {
  return [...around].reverse().flatMap(([name, facing, offset]) => [
    { pos: add(center, offset), kind: "impulse" as const, facing, command: `scoreboard players add ${seq} order 1`, alwaysActive: false },
    { pos: add(center, offset, 2), kind: "chain" as const, facing, command: `scoreboard players operation ${prefix}${name} order = ${seq} order` },
  ]);
}

const copies = 8;
const buttonAt = (copy: number): Vec3 => [6 + (copy % 4) * 12, -55, 8 + Math.floor(copy / 4) * 16];
const button = (copy: number): PlaytestButton => ({ label: `copy ${copy}`, pos: buttonAt(copy), facing: "south" });
const layouts = Array.from({ length: copies }, (_, copy) => ({ commandBlocks: recorders(`c${copy}`, buttonAt(copy), directions, `#seq${copy}`) }));
const holders = (prefix: string, names: string[]) => names.map((name) => `${prefix}${name}`);

/** 記録したスコアを、実行した順の向きの名前に並べる */
function order(scores: Record<string, number> | undefined, prefix: string, names: string[]): string[] {
  const ranked = names.map((name) => [name, scores?.[`${prefix}${name}`]] as const);
  if (ranked.some(([, rank]) => rank === undefined)) throw new Error(`missing ranks: ${JSON.stringify(ranked)}`);
  return [...ranked].sort((a, b) => a[1]! - b[1]!).map(([name]) => name);
}

const names = directions.map(([name]) => name);

function scenario(edition: "java" | "bedrock"): Scenario {
  const press: Action[] = Array.from({ length: copies }, (_, copy) => ({
    run: `setblock ${buttonAt(copy).join(" ")} ${edition === "java" ? javaButton(button(copy), true) : bedrockButton(button(copy), true)}`,
  }));
  return {
    id: "impulse-order",
    description: "押した状態のボタンを setblock で置き、隣の6個のインパルスの実行順を記録する",
    setup: ["scoreboard objectives add order dummy"],
    actions: [...layouts, ...press, { ticks: 5 }],
    observe: { scores: ["order"] },
  };
}

it("runs impulse blocks next to a set button in neighbor update order on Java and varies on BDS", async () => {
  const java = await runJava(scenario("java"));
  const javaOrders = Array.from({ length: copies }, (_, copy) => order(java.state.scores?.order, `c${copy}`, names));
  console.log(`Java setblock button orders: ${JSON.stringify(javaOrders)}`);
  for (const observed of javaOrders) expect(observed).toEqual(["W", "E", "D", "U", "N", "S"]);

  const bedrock = await runBedrock({ ...scenario("java"), bedrock: { actions: scenario("bedrock").actions } });
  const bedrockOrders = Array.from({ length: copies }, (_, copy) => order(bedrock.state.scores?.order, `c${copy}`, names));
  console.log(`BDS setblock button orders: ${JSON.stringify(bedrockOrders)}`);
  // 実行ごとに揺れる順は期待値にしない（CLAUDE.md）。全部が1回ずつ動いたことだけを確かめる
  for (const observed of bedrockOrders) expect([...observed].sort()).toEqual([...names].sort());
  for (const copy of Array.from({ length: copies }, (_, c) => c)) {
    for (const holder of holders(`c${copy}`, names)) expect(bedrock.state.scores?.order?.[holder]).toBeGreaterThan(0);
  }
}, 600_000);

it("runs impulse blocks around a lever and its attached block in Java's two update sweeps", async () => {
  // レバーは北のインパルス（N）に付ける。南は試験プレイヤーが立つので空ける。
  // 付いたブロック N の西・東・下・上にもインパルスを置く（N の北は N のチェーン）。強い動力で N 越しに動く
  const lever: Vec3 = [20, -59, 20];
  const attached = add(lever, [0, 0, -1]);
  const own = directions.filter(([name]) => name !== "S");
  const second = directions.filter(([name]) => ["W", "E", "D", "U"].includes(name)).map(([name, facing, offset]) => [`${name}2`, facing, offset] as typeof directions[number]);
  const blocks = [...recorders("lever", lever, own, "#seqLever"), ...recorders("lever", attached, second, "#seqLever")];
  const java = await JavaServer.startCarpet();
  const log: string[] = [];
  try {
    await java.exec("tick freeze");
    await javaAction(java, { run: "scoreboard objectives add order dummy" }, log);
    await javaAction(java, { commandBlocks: blocks }, log);
    await javaAction(java, { run: `setblock ${lever.join(" ")} minecraft:lever[face=wall,facing=south,powered=false]` }, log);
    await java.spawnFakePlayer("Je2beOrder", [lever[0] + 0.5, -60, lever[2] + 2.5]);
    await java.rightClickFakePlayer("Je2beOrder", [lever[0] + 0.5, lever[1] + 0.5, lever[2] + 0.2]);
    await javaTicks(java, 5);
    expect(await java.exec(`execute if block ${lever.join(" ")} minecraft:lever[powered=true]`)).toMatch(/Test passed/);
    const scores = (await java.dump({ scores: true })).scores?.find((o) => o.objective === "order")?.scores ?? [];
    const ranks = Object.fromEntries(scores.map((row) => [row.participant, row.score]));
    const leverNames = [...own.map(([name]) => name), ...second.map(([name]) => name)];
    const observed = order(ranks, "lever", leverNames);
    console.log(`Java lever press order: ${JSON.stringify(observed)}`);
    expect(observed).toEqual(["W", "E", "D", "U", "N", "W2", "E2", "D2", "U2"]);
  } finally {
    await java.stop();
  }
}, 600_000);

it("powers the impulse blocks around the attached block with a set button on BDS but not on Java (#1437)", async () => {
  // 壁のボタンは N に付ける。N の西・東・下・上のインパルスは、ボタン自身とは隣り合わない
  const pressed: PlaytestButton = { label: "attached", pos: [20, -55, 20], facing: "south" };
  const attached = add(pressed.pos, [0, 0, -1]);
  const north = directions.filter(([name]) => name === "N");
  const around = directions.filter(([name]) => ["W", "E", "D", "U"].includes(name)).map(([name, facing, offset]) => [`${name}2`, facing, offset] as typeof directions[number]);
  const blocks: Action = { commandBlocks: [...recorders("b", pressed.pos, north, "#seq"), ...recorders("b", attached, around, "#seq")] };
  const press = (block: string): Action[] => [blocks, { run: `setblock ${pressed.pos.join(" ")} ${block}` }, { ticks: 10 }];
  const s: Scenario = {
    id: "set-button-attached", description: "押した状態のボタンを setblock で置き、付いたブロックの隣のインパルスが動くかを見る",
    setup: ["scoreboard objectives add order dummy"], actions: press(javaButton(pressed, true)),
    bedrock: { actions: press(bedrockButton(pressed, true)) }, observe: { scores: ["order"] },
  };
  const ran = (scores: Record<string, number> | undefined) => ["N", ...around.map(([name]) => name)].filter((name) => scores?.[`b${name}`] !== undefined);
  const java = ran((await runJava(s)).state.scores?.order);
  const bedrock = ran((await runBedrock(s)).state.scores?.order);
  console.log(`set button: ${JSON.stringify({ java, bedrock })}`);
  expect(java).toEqual(["N"]);
  expect(bedrock).toEqual(["N", "W2", "E2", "D2", "U2"]);
}, 600_000);
