import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { NormalizedState, Vec3 } from "../scenario/types.ts";
import { entityMap, entityRooms } from "./entities.ts";
import { runRepresentativeMap } from "./run.ts";
import { assertBedrockBaseline } from "./bedrock-baseline.ts";

type Reading = { id: string; state: NormalizedState };
const pose = (pos: Vec3, yaw = 0) => ({ pos, rot: [0, yaw === 180 ? -180 : yaw] });
const closed = ["minecraft:iron_block", "minecraft:iron_block"];
const open = ["minecraft:air", "minecraft:air"];

test("representative entities record selective movement, equipment checks and dropped-key gates", async () => {
  const temp = mkdtempSync(join(tmpdir(), "je2be-entities-"));
  try {
    const output = join(temp, "entities");
    const result = await runRepresentativeMap(entityMap, output);
    const actual = readFileSync(join(output, "java.json"), "utf8");
    const [{ checkpoints }] = JSON.parse(actual) as [{ checkpoints: Reading[] }];
    const byId = new Map(checkpoints.map(({ id, state }) => [id, state]));

    expect(byId.get("entrance")?.scores?.repr_stage?.stage).toBe(3);
    for (const [index, room] of entityRooms.entries()) {
      const { phase, inspected, uses, tags, moved, gate, gateTop } = room;
      const read = (step: string) => byId.get(`room-${index + 1}-${step}`)!;
      const scores = (step: string) => [phase, inspected, uses].map((holder) => read(step).scores?.repr_entity?.[holder]);
      const door = (step: string) => [gate, gateTop].map((block) => read(step).blocks?.[block.join(",")]);
      const stand = `minecraft:armor_stand ${tags.actor}`;
      const control = `minecraft:armor_stand ${tags.control}`;
      const marker = `minecraft:marker ${tags.marker}`;
      const key = `minecraft:item ${tags.key}`;

      expect(read("early")).toEqual(read("initial"));
      expect(read("reset")).toEqual(read("initial"));
      expect(scores("prepared")).toEqual([1, 0, 0]);
      expect(read("prepared").entities).toEqual({ [stand]: 1, [control]: 1, [marker]: 1 });
      expect(read("prepared").entityPoses).toEqual({
        [tags.actor]: pose(room.origin),
        [tags.control]: pose(room.controlPos),
        [tags.marker]: pose(room.via),
      });

      expect(scores("routed")).toEqual([2, 0, 0]);
      expect(read("routed").entities).toEqual({ [`${stand},${moved}`]: 1, [control]: 1, [marker]: 1 });
      expect(read("routed").entityPoses).toEqual({
        [tags.actor]: pose(room.target, room.yaw),
        [tags.control]: pose(room.controlPos),
        [tags.marker]: pose(room.target),
      });
      expect(scores("inspected")).toEqual([3, 1, 0]);
      expect(read("inspected").entityPoses).toEqual({
        [tags.actor]: pose(room.destination, room.yaw),
        [tags.control]: pose(room.controlPos),
        [tags.marker]: pose(room.target),
      });

      expect(scores("ready")).toEqual([4, 1, 0]);
      expect(read("ready").entities).toEqual({ [control]: 1 });
      expect(read("ready").entityPoses).toEqual({
        [tags.actor]: null, [tags.control]: pose(room.controlPos), [tags.marker]: null,
      });
      // Undo each invalid input outside the puzzle and verify that the next trial starts at the same state.
      for (const [wrong, reset] of [["wrong-count", "before-wrong-item"], ["wrong-item", "before-key"]] as const) {
        expect(read(wrong)).toEqual({ ...read("ready"), entities: { [control]: 1, [key]: 1 } });
        expect(read(reset)).toEqual(read("ready"));
      }
      for (const step of ["initial", "early", "prepared", "routed", "reset", "inspected", "ready", "wrong-count", "wrong-item"]) {
        expect(door(step)).toEqual(closed);
      }
      expect(door("opened")).toEqual(open);
      expect(scores("opened")).toEqual([5, 1, 1]);
      expect(read("opened").entities).toEqual({ [control]: 1 });
      expect(read("repeated")).toEqual(read("opened"));
    }

    expect(byId.get("exit")?.scores?.repr_stage?.stage).toBe(4);
    expect(byId.get("exit")?.blocks).toEqual({ "5,-58,18": "minecraft:gold_block" });
    expect(actual).toBe(readFileSync(new URL("./entities.java.json", import.meta.url), "utf8"));

    // Remaining gaps have checkpoint owners in bedrock-baseline.json; full agreement belongs to #420.
    expect(result.sections).toHaveLength(1);
    const bedrock = result.sections[0]!;
    if (!("checkpoints" in bedrock)) throw new Error(JSON.stringify(bedrock));
    expect(bedrock.checkpoints.map(({ id }) => id)).toEqual(checkpoints.map(({ id }) => id));
    const bedrockById = new Map(bedrock.checkpoints.map(({ id, state }) => [id, state]));
    for (const [index, room] of entityRooms.entries()) {
      const key = `minecraft:item ${room.tags.key}`;
      for (const step of ["wrong-count", "wrong-item"]) {
        expect(bedrockById.get(`room-${index + 1}-${step}`)?.entities?.[key]).toBe(1);
      }
    }
    const matched = bedrock.checkpoints.filter(({ comparison }) => comparison.passed).length;
    assertBedrockBaseline(bedrock);
    console.log(`representative-map entities: ${bedrock.status}, ${matched}/${checkpoints.length} checkpoints, ${result.elapsedMs} ms`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
