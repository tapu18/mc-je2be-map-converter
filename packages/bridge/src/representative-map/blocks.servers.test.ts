import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { NormalizedState, Vec3 } from "../scenario/types.ts";
import { blockClues, blockMap, blockRooms } from "./blocks.ts";
import { runRepresentativeMap } from "./run.ts";
import { assertBedrockBaseline } from "./bedrock-baseline.ts";

it("records every block puzzle and compares the converted section on BDS", async () => {
  const temp = mkdtempSync(join(tmpdir(), "je2be-blocks-"));
  try {
    const output = join(temp, "blocks");
    const result = await runRepresentativeMap(blockMap, output);
    const actual = readFileSync(join(output, "java.json"), "utf8");
    const [{ checkpoints }] = JSON.parse(actual) as [{ checkpoints: { id: string; state: NormalizedState }[] }];
    const byId = new Map(checkpoints.map(({ id, state }) => [id, state]));
    const blocks = (state: NormalizedState, positions: Vec3[]) => positions.map((p) => state.blocks?.[p.join(",")]);
    const air = "minecraft:air";
    const gate = "minecraft:chiseled_stone_bricks";

    for (const [index, room] of blockRooms.entries()) {
      const n = index + 1;
      const before = byId.get(`${n}-before-button`)!;
      const clues = byId.get(`${n}-clues`)!;
      const wrong = byId.get(`${n}-wrong-lever`)!;
      const bridge = byId.get(`${n}-bridge`)!;
      const retracted = byId.get(`${n}-bridge-retracted`)!;
      const passage = byId.get(`${n}-passage`)!;
      const cluePositions = [room.sign, room.lectern];
      const deployed = room.bridge.flatMap((id) => [`minecraft:${id}`, `minecraft:${id}`]);
      const absent = deployed.map(() => air);
      for (const state of [before, wrong, retracted]) {
        expect(blocks(state, room.bridgePositions)).toEqual(absent);
        expect(blocks(state, room.gatePositions)).toEqual([gate, gate]);
      }
      for (const door of blocks(before, room.doorPositions)) expect(door).toContain("open=false");
      for (const door of blocks(clues, room.doorPositions)) expect(door).toContain("open=true");
      expect(blocks(before, cluePositions)).toEqual([air, air]);
      expect(cluePositions.map((p) => before.blockText?.[p.join(",")])).toEqual([null, null]);
      expect(blocks(clues, cluePositions)).toEqual([
        "minecraft:oak_sign[rotation=4,waterlogged=false]",
        "minecraft:lectern[facing=west,has_book=true,powered=false]",
      ]);
      expect(cluePositions.map((p) => clues.blockText?.[p.join(",")])).toEqual([
        blockClues[index]!.sign, blockClues[index]!.book,
      ]);
      const originalPattern = room.passagePositions.map(() => "minecraft:smooth_stone");
      expect(blocks(wrong, room.passagePositions)).toEqual(originalPattern);
      expect(blocks(retracted, room.passagePositions)).toEqual(originalPattern);
      expect(blocks(bridge, room.bridgePositions)).toEqual(deployed);
      expect(blocks(bridge, room.gatePositions)).toEqual([gate, gate]);
      expect(blocks(passage, room.bridgePositions)).toEqual(deployed);
      expect(blocks(passage, room.gatePositions)).toEqual([air, air]);
      expect(blocks(passage, room.passagePositions)).toEqual(room.pattern.map((id) => `minecraft:${id}`));
      for (const state of [before, clues, wrong, bridge, retracted]) expect(state.scores?.repr_stage?.stage).toBe(0);
      expect(passage.scores?.repr_stage?.stage).toBe(n === blockRooms.length ? 1 : 0);
    }

    expect(byId.get("after-repeat-input")).toEqual({
      scores: { repr_stage: { stage: 1 } },
      blocks: { "55,-57,8": air },
    });
    const expected = readFileSync(new URL("./blocks.java.json", import.meta.url), "utf8");
    expect(actual).toBe(expected);

    // #420 owns full agreement; the baseline below protects existing matched checkpoints.
    expect(result.sections).toHaveLength(1);
    const bedrock = result.sections[0]!;
    if (!("checkpoints" in bedrock)) throw new Error(JSON.stringify(bedrock));
    expect(bedrock.checkpoints.map(({ id }) => id)).toEqual(checkpoints.map(({ id }) => id));
    const bedrockById = new Map(bedrock.checkpoints.map(({ id, state }) => [id, state]));
    for (const [index, { lectern }] of blockRooms.entries()) {
      const key = lectern.join(",");
      const before = bedrockById.get(`${index + 1}-before-button`)!;
      const clues = bedrockById.get(`${index + 1}-clues`)!;
      expect(before.blocks?.[key]).toBe(air);
      expect(before.blockText?.[key]).toBeNull();
      expect(clues.blockText?.[key]).toEqual(blockClues[index]!.book);
    }
    for (const [index, { sign }] of blockRooms.entries()) {
      const key = sign.join(",");
      for (const event of ["before-button", "clues"]) {
        const id = `${index + 1}-${event}`;
        const expected = byId.get(id)!;
        const observed = bedrockById.get(id)!;
        if (event === "before-button") expect(observed.blocks?.[key], id).toEqual(expected.blocks?.[key]);
        else {
          // The general reverse mapper cannot distinguish dry and waterlogged standing signs.
          const rotation = expected.blocks?.[key]?.toString().match(/rotation=(\d+)/)?.[1];
          expect(observed.blocks?.[key], id).toMatchObject({ unmapped: `minecraft:standing_sign{"ground_sign_direction":${rotation}}` });
        }
        expect(observed.blockText?.[key], id).toEqual(expected.blockText?.[key]);
      }
    }
    // The door halves and levers cannot be mapped back uniquely; only the required states are compared (#508).
    const checksById = new Map(bedrock.checkpoints.map(({ id, comparison }) => [id, comparison.checks]));
    for (const [index, room] of blockRooms.entries()) {
      const statuses = (id: string, positions: Vec3[]) => checksById.get(`${index + 1}-${id}`)!
        .filter((c) => positions.some((p) => c.path.startsWith(`blocks.${p.join(",")}.`))).map(({ path, status }) => ({ path, status }));
      const door = room.doorPositions.flatMap((p) => ["half", "open"].map((s) => ({ path: `blocks.${p.join(",")}.${s}`, status: "matched" })));
      expect(statuses("before-button", room.doorPositions)).toEqual(door);
      expect(statuses("wrong-lever", room.levers)).toEqual(room.levers.map((p) => ({ path: `blocks.${p.join(",")}.powered`, status: "matched" })));
    }
    assertBedrockBaseline(bedrock);
    console.log(`representative-map blocks: ${bedrock.status}, ${result.elapsedMs} ms`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
