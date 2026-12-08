import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { blockAt, blockEntities, child, nbtToPlain } from "@je2be/core";
import { extractWorld, JavaWorld } from "@je2be/converter";
import type { NormalizedState } from "../scenario/types.ts";
import { progressMap, progressRelays } from "./progress.ts";
import { runRepresentativeMap } from "./run.ts";
import { assertBedrockBaseline } from "./bedrock-baseline.ts";

it("records the progression relays, including cancellation and persistence, and compares the converted section on BDS", async () => {
  const temp = mkdtempSync(join(tmpdir(), "je2be-progress-"));
  try {
    const output = join(temp, "progress");
    const result = await runRepresentativeMap(progressMap, output);
    const actual = readFileSync(join(output, "java.json"), "utf8");
    const [{ checkpoints }] = JSON.parse(actual) as [{ checkpoints: { id: string; state: NormalizedState }[] }];
    const byId = new Map(checkpoints.map(({ id, state }) => [id, state]));
    const air = "minecraft:air";
    const iron = "minecraft:iron_block";
    const gold = "minecraft:gold_block";
    expect(byId.get("entrance")?.scores?.repr_stage?.stage).toBe(1);

    for (const [index, room] of progressRelays.entries()) {
      const state = (id: string) => byId.get(`relay-${index + 1}-${id}`)!;
      const scores = (id: string) => state(id).scores?.[room.objective];
      const accepted = (id: string) => state(id).storage?.[room.storage];
      const blocks = (id: string) => [room.marker, room.gate, room.top, room.rail].map((pos) => state(id).blocks?.[pos.join(",")]);
      const stage = (id: string) => state(id).scores?.repr_stage?.stage;
      const relay = (id: string) => state(id).scores?.repr_progress?.relay;

      expect(scores("initial")).toEqual({
        input: 0, queued: 0, checks: 0, readback: 0, result: 0,
        acquired: 0, retained: 0, armed: 0, cancelled: 0, elapsed: 0, opened: 0,
      });
      expect(accepted("initial")).toMatchObject({ accepted: 0 });
      expect(blocks("initial")).toEqual([air, iron, iron, "minecraft:light_gray_wool"]);
      expect(relay("initial")).toBe(index);

      for (const [attempt, value] of room.wrong.entries()) {
        const wrong = `wrong-${value}`;
        expect(scores(wrong)).toMatchObject({
          input: value, queued: 0, checks: attempt + 1, readback: value,
          result: 0, acquired: 0, armed: 0, elapsed: 0, opened: 0,
        });
        expect(accepted(wrong)).toMatchObject({ accepted: 0, candidate: value });
        expect(blocks(wrong)).toEqual([air, iron, iron, "minecraft:red_wool"]);
        expect(stage(wrong)).toBe(1);
        expect(relay(wrong)).toBe(index);
      }

      const qualified = { input: 3, readback: 3, result: 3, acquired: 1, opened: 0, elapsed: 0 };
      if (index === 0) {
        expect(scores("armed")).toMatchObject({ ...qualified, armed: 1, cancelled: 0 });
        expect(scores("cancelled")).toMatchObject({ ...qualified, armed: 0, cancelled: 1, retained: 0 });
        expect(blocks("cancelled")).toEqual([gold, iron, iron, "minecraft:blue_wool"]);
        expect(scores("restored")).toEqual({ ...scores("cancelled"), retained: 3 });
        expect(blocks("restored")).toEqual(blocks("cancelled"));
        expect(accepted("restored")).toMatchObject({ accepted: 3, candidate: 3 });
      }

      expect(scores("before-expiry")).toMatchObject({
        ...qualified, armed: 1, checks: room.wrong.length + (index === 0 ? 2 : 1),
      });
      const [x, y, z] = room.marker;
      expect(accepted("before-expiry")).toEqual({ accepted: 3, candidate: 3, marker: { x, y, z } });
      expect(blocks("before-expiry")).toEqual([gold, iron, iron, "minecraft:yellow_wool"]);
      expect(stage("before-expiry")).toBe(1);
      expect(relay("before-expiry")).toBe(index);

      expect(scores("opened")).toMatchObject({ ...qualified, armed: 0, elapsed: 1, opened: 1 });
      expect(blocks("opened")).toEqual([gold, air, air, "minecraft:lime_wool"]);
      expect(stage("opened")).toBe(index === progressRelays.length - 1 ? 2 : 1);
      expect(relay("opened")).toBe(index + 1);
      expect(state("repeated")).toEqual(state("opened"));
    }

    const completed = byId.get("relay-1-completed-save")!;
    expect(completed.scores?.repr_relay_1).toMatchObject({ acquired: 1, retained: 3, cancelled: 1, opened: 1 });
    expect(completed.storage?.["representative:relay_1"]).toMatchObject({ accepted: 3 });
    const exit = byId.get("relay-4-exit")!;
    expect(exit.scores?.repr_relay_4).toEqual({ ...byId.get("relay-4-repeated")?.scores?.repr_relay_4, retained: 3 });
    expect(exit.scores?.repr_stage?.stage).toBe(2);
    expect(actual).toBe(readFileSync(new URL("./progress.java.json", import.meta.url), "utf8"));

    // #793: the button labels stay as wall signs in the saved initial world, and nothing broke into dropped items.
    const initial = join(output, "java-world");
    const world = new JavaWorld(initial);
    for (const { pos: [x, y, z], label } of progressRelays.flatMap((room) => room.labels)) {
      const chunk = world.chunk("minecraft:overworld", Math.floor(x / 16), Math.floor(z / 16))!;
      expect(blockAt(chunk, x, y, z)?.name, label).toBe("minecraft:oak_wall_sign");
      const sign = blockEntities(chunk).find((be) => [child(be, "x"), child(be, "y"), child(be, "z")]
        .every((tag, i) => tag?.type === "int" && tag.value === [x, y, z][i]));
      expect(JSON.stringify(sign && nbtToPlain(sign)), label).toContain(JSON.stringify(label));
    }
    expect(extractWorld(initial).entities.filter(({ nbt }) => nbt.id === "minecraft:item")).toEqual([]);

    // Exercise every checkpoint and protect the stable matches with the baseline below.
    expect(result.sections).toHaveLength(1);
    const bedrock = result.sections[0]!;
    if (!("checkpoints" in bedrock)) throw new Error(JSON.stringify(bedrock));
    expect(bedrock.checkpoints.map(({ id }) => id)).toEqual(checkpoints.map(({ id }) => id));
    const bedrockFirst = (id: string) =>
      bedrock.checkpoints.find((point) => point.id === `relay-1-${id}`)?.state.scores?.repr_relay_1;
    expect(bedrockFirst("wrong-2")).toMatchObject({ readback: 2, result: 0, acquired: 0 });
    expect(bedrockFirst("cancelled")).toMatchObject({ armed: 0, cancelled: 1, elapsed: 0, retained: 0 });
    expect(bedrockFirst("restored")).toMatchObject({ acquired: 1, retained: 3 });
    expect(bedrockFirst("before-expiry")).toMatchObject({ readback: 3, armed: 1, elapsed: 0 });
    expect(bedrockFirst("opened")).toMatchObject({ armed: 0, elapsed: 1 });
    // #509: the runtime storage is observed on BDS and compared with the Java NBT, not only read back into scores.
    const firstStorage = (id: string) => bedrock.checkpoints.find((point) => point.id === `relay-1-${id}`)!;
    for (const [id, accepted] of [["initial", 0], ["before-expiry", 3], ["restored", 3], ["completed-save", 3]] as const) {
      const point = firstStorage(id);
      expect(point.state.storage?.["representative:relay_1"]).toMatchObject({ accepted });
      const status = point.comparison.checks.find((o) => o.path === "storage.representative:relay_1.accepted")?.status;
      expect(status, id).toBe("matched");
    }
    assertBedrockBaseline(bedrock);
    console.log(`representative-map progress: ${bedrock.status}, ${result.elapsedMs} ms`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
