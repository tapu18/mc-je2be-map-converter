// ピストンの伸縮の間に、コマンドから `piston_head[short=true]` が見えるか（#1414）。Java だけで記録する。
// 毎 tick、tick 関数・反復のコマンドブロック・tick の合間（RCON）の3か所で、ピストンの頭の位置を調べる。
import { expect, it } from "vitest";
import { runJava } from "./scenario/run.ts";
import type { Action, Facing, Scenario, Vec3 } from "./scenario/types.ts";

const facings: [Facing, Vec3][] = [
  ["down", [0, -1, 0]], ["up", [0, 1, 0]], ["north", [0, 0, -1]], ["south", [0, 0, 1]], ["west", [-1, 0, 0]], ["east", [1, 0, 0]],
];
const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const probes = ["function", "block", "between"] as const;

const pistons = (["piston", "sticky_piston"] as const).flatMap((id, row) => [false, true].flatMap((loaded, column) => facings.map(([facing, offset], i) => {
  const base: Vec3 = [8 + i * 6, -50, 8 + (row * 2 + column) * 8];
  // 動力は頭と逆の側に置く
  return { id, facing, base, head: add(base, offset), load: loaded ? add(base, offset) : undefined, power: add(base, offset, -1) };
})));

const count = (probe: string): string[] => pistons.flatMap(({ head }) => ["true", "false"].map(short =>
  `execute if block ${head.join(" ")} piston_head[short=${short}] run scoreboard players add ${probe}_${short} short 1`,
).concat(`execute if block ${head.join(" ")} moving_piston run scoreboard players add ${probe}_moving short 1`));

const power = (block: string): Action[] => pistons.map(({ power: at }) => ({ run: `setblock ${at.join(" ")} ${block}` }));
const step: Action[] = [{ ticks: 1 }, { run: "function t:between" }];
const steps = (n: number): Action[] => Array.from({ length: n }, () => step).flat();

it("never shows a short head to commands while pistons move, and keeps one that a command places", async () => {
  const lone: Vec3 = [50, -50, 50];
  const scenario: Scenario = {
    id: "piston-head-short",
    description: "ピストンの伸縮の間の piston_head の short を毎 tick 調べる",
    setup: [
      "scoreboard objectives add short dummy",
      ...pistons.flatMap(({ id, facing, base, load }) => [
        `setblock ${base.join(" ")} ${id}[facing=${facing}]`, ...load ? [`setblock ${load.join(" ")} stone`] : [],
      ]),
    ],
    datapack: {
      functions: Object.fromEntries(probes.map(probe => [`t:${probe}`, count(probe)])),
      functionTags: { "minecraft:tick": { values: ["t:function"] } },
    },
    actions: [
      { commandBlocks: [{ pos: [2, -50, 2], kind: "repeat", facing: "south", command: "function t:block" }] },
      ...power("redstone_block"), ...steps(6), ...power("air"), ...steps(6),
      // 伸びきる前に動力を切る
      ...[1, 2, 3].flatMap(ticks => [...power("redstone_block"), ...steps(ticks), ...power("air"), ...steps(6)]),
      { run: `setblock ${lone.join(" ")} piston_head[facing=up,short=true]` }, { ticks: 5 },
      { run: `execute store success score placed_true short if block ${lone.join(" ")} piston_head[short=true]` },
      { run: `execute store success score placed_false short if block ${lone.join(" ")} piston_head[short=false]` },
    ],
    observe: { scores: ["short"] },
  };
  const { state } = await runJava(scenario);
  const scores = state.scores?.short ?? {};
  console.log(`Java piston heads: ${JSON.stringify(scores)}`);
  for (const probe of probes) {
    // 動いている途中と伸びきった後を実際に見ている
    expect(scores[`${probe}_moving`], probe).toBeGreaterThan(0);
    expect(scores[`${probe}_false`], probe).toBeGreaterThan(0);
    expect(scores[`${probe}_true`], probe).toBeUndefined();
  }
  expect(scores).toMatchObject({ placed_true: 1, placed_false: 0 });
}, 600_000);
