import { rmSync } from "node:fs";
import { expect, it } from "vitest";
import { BedrockServer } from "./bedrock.ts";
import { buildConvertedWorld } from "./scenario/run.ts";
import type { ScenarioCommandBlock } from "./scenario/types.ts";

it("uses Chunker's primary states for placement and exact block conditions", async () => {
  const mushroom = "minecraft:brown_mushroom_block";
  const mushroomA = `${mushroom}[down=false,east=false,north=true,south=true,up=false,west=true]`;
  const mushroomB = `${mushroom}[down=false,east=false,north=true,south=true,up=true,west=false]`;
  const beets = "minecraft:beetroots[age=1]";
  const slab = "minecraft:oak_slab[type=top]";
  const repeater = (locked: boolean) => `minecraft:repeater[delay=1,facing=north,locked=${locked},powered=false]`;
  const placement = [
    `setblock 3 -59 2 ${beets}`,
    `fill 4 -59 2 5 -59 2 ${beets}`,
    `setblock 6 -59 6 ${mushroomA}`,
    `fill 8 -59 6 8 -59 6 ${mushroomB}`,
  ];
  const condition = (kind: "if" | "unless", pos: string, block: string) =>
    `execute ${kind} block ${pos} ${block} run scoreboard players add probe checks 1`;
  const checks = [
    ...[2, 3, 4, 5, 6].flatMap(x => [
      [condition("if", `${x} -59 2`, beets), Number(x !== 6)],
      [condition("unless", `${x} -59 2`, beets), Number(x === 6)],
      [condition("if", `${x} -59 2`, "minecraft:beetroots"), 1],
    ] as const),
    ...[2, 4, 6, 8].map(x => [condition("if", `${x} -59 6`, "brown_mushroom_block"), 1] as const),
    ...[2, 8].flatMap(x => [
      [condition("if", `${x} -59 10`, slab), 1],
      [condition("unless", `${x} -59 10`, slab), 0],
    ] as const),
    // BE 1.26.70 added `locked`. Chunker writes it in the 1.26.70 format (#1393); BDS filled it in for the 1.26.60 format (#850).
    ...[12, 14].flatMap(x => [true, false].map(locked => [condition("if", `${x} -59 2`, repeater(locked)), Number(locked === (x === 12))] as const)),
  ];
  const unsupported = [
    [condition("if", "2 -59 6", mushroomA), "同じ BE 主層の状態"],
    [condition("unless", "4 -59 6", `${mushroom}[up=true]`), "同じ BE 主層の状態"],
    [condition("if", "2 -59 10", "minecraft:oak_slab[type=top,waterlogged=true]"), "水没の有無"],
    [condition("unless", "8 -59 10", "minecraft:oak_slab[type=top,waterlogged=false]"), "水没の有無"],
  ] as const;
  const wetPlacement = "setblock 12 -59 10 minecraft:oak_slab[type=top,waterlogged=true]";
  const commandBlocks = [...placement, ...checks.map(([cmd]) => cmd), ...unsupported.map(([cmd]) => cmd), wetPlacement]
    .map((command, i): ScenarioCommandBlock => ({
      command, pos: [i % 16, -57, 12 + Math.floor(i / 16)], kind: "impulse", facing: "up", alwaysActive: false,
    }));
  const { work, world, report } = await buildConvertedWorld({
    description: "Chunker block states and commands",
    setup: [
      "gamerule minecraft:random_tick_speed 0",
      // The pulled runtime chains need this objective in the converted initial state.
      "scoreboard objectives add checks dummy",
      "scoreboard players set probe checks 0",
      "fill 2 -60 2 6 -60 2 minecraft:farmland[moisture=7]",
      `setblock 2 -59 2 ${beets}`,
      "setblock 6 -59 2 minecraft:beetroots[age=2]",
      `setblock 2 -59 6 ${mushroomA} strict`,
      `setblock 4 -59 6 ${mushroomB} strict`,
      "setblock 2 -59 10 minecraft:oak_slab[type=top,waterlogged=true] strict",
      "setblock 8 -59 10 minecraft:oak_slab[type=top,waterlogged=false] strict",
      "fill 10 -60 2 14 -60 2 minecraft:stone",
      // The powered repeater at x=11 locks the one at x=12.
      "setblock 10 -59 2 minecraft:redstone_block",
      "setblock 11 -59 2 minecraft:repeater[facing=west,powered=true]",
      `setblock 12 -59 2 ${repeater(true)}`,
      `setblock 14 -59 2 ${repeater(false)}`,
    ],
    actions: [{ commandBlocks }],
    observe: {},
  }, []);

  try {
    const rewritten = new Map(report.commands?.commandBlocks.map(entry => [entry.java, entry]));
    const bedrock = (java: string): string => {
      const entry = rewritten.get(java);
      // Bedrock grows a beetroot through several values per Java age, so the runtime reads `age=1` (#1521).
      const chain = report.commands?.chains.find(c => c.head.dimension === entry?.dimension && c.head.pos.every((v, i) => v === entry.pos[i]));
      expect(entry, java).toMatchObject({ status: chain?.status === "runtime" ? expect.any(String) : "rewritten", bedrock: expect.any(String) });
      return entry!.bedrock!;
    };
    for (const [java, reason] of unsupported) {
      expect(rewritten.get(java), java).toMatchObject({
        status: "unsupported",
        issues: [{ severity: "unsupported", message: expect.stringContaining(reason) }],
      });
    }
    expect(rewritten.get(wetPlacement)).toMatchObject({
      status: "rewritten",
      issues: [{ severity: "warning", message: expect.stringContaining("水が入らない") }],
    });

    const bds = await BedrockServer.start({ world, tickingArea: [0, 0, 15, 15] });
    try {
      const exec = async (command: string, successCount: number) => {
        expect(await bds.exec(command), command).toMatchObject({ ok: true, result: { successCount } });
      };
      await exec("gamerule randomtickspeed 0", 1);
      await exec("scoreboard players set probe checks 0", 1);
      for (const java of placement) await exec(bedrock(java), 1);
      await exec(bedrock(wetPlacement), 1);
      let total = 0;
      for (const [java, expected] of checks) {
        const entry = rewritten.get(java)!;
        const chain = report.commands?.chains.find(c => c.head.dimension === entry.dimension && c.head.pos.every((v, i) => v === entry.pos[i]));
        // Exact conditions that require runtime reads pull the other checks sharing this score into
        // the writable phase (#625). Their launchers return 0 before the condition is evaluated.
        await exec(bedrock(java), chain?.deferred ? 0 : expected);
        total += expected;
        await expect.poll(async () => {
          const {result} = await bds.request<{objective: string; scores: {participant: string; score: number}[]}[]>("scores");
          return result?.find(s => s.objective === "checks")?.scores.find(s => s.participant === "probe")?.score;
        }, {timeout: 10_000}).toBe(total);
      }
      await exec(`execute if score probe checks matches ${checks.reduce((sum, [, count]) => sum + count, 0)} run say count`, 1);

      // Distinguish the original mismatch and the two collapsed Java states in live BDS.
      await exec('execute if block 2 -59 2 minecraft:beetroot ["growth"=3] run say old', 0);
      for (const x of [2, 4, 6, 8]) {
        await exec(`execute if block ${x} -59 6 ${mushroom} ["huge_mushroom_bits"=14] run say same`, 1);
      }
      for (const [x, waterlogged] of [[2, true], [8, false], [12, false]] as const) {
        expect(await bds.request("blockWaterlogged", { pos: [x, -59, 10] })).toMatchObject({ ok: true, result: waterlogged });
        await exec(`execute if block ${x} -59 10 minecraft:water run say layer`, 0);
      }
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
