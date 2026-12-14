import { expect, test } from "vitest";
import { dataMap, dataPlayer } from "./data-room.ts";
import { testRoom } from "./room-recording.ts";

test("forges a chest key, consumes a click once, and requires the issued handle to be selected", async () => {
  await testRoom(dataMap, ({ initial, forged, "wrong-slot": wrongSlot, "click-cleared": cleared, exit }) => {
    expect(initial).toMatchObject({
      scores: { repr_stage: { stage: 7 }, repr_data: { container: 0, text: 0, clicks: 0, owned: 0, held: 0 } },
      blocks: { "21,-57,16": "minecraft:iron_block", "29,-57,16": "minecraft:iron_block" },
    });
    expect(forged).toMatchObject({
      scores: { repr_data: { container: 1, text: 1, clicks: 0, owned: 0, held: 0 } },
      blocks: { "21,-57,16": "minecraft:air", "29,-57,16": "minecraft:iron_block" },
    });
    expect(wrongSlot).toMatchObject({
      scores: { repr_data: { clicks: 1, pending: 0, issued: 1, owned: 1, held: 0 } },
      blocks: { "29,-57,16": "minecraft:iron_block" },
      players: { [dataPlayer]: { slots: [
        { id: "minecraft:shears", count: 1, name: "Relay shears", lore: ["Keep this in your inventory"] },
        { slot: 1, id: "minecraft:wooden_sword", count: 1, name: "Relay handle", lore: ["Select this to open the passage"] },
      ] } },
    });
    expect(cleared).toEqual(wrongSlot);
    expect(exit).toMatchObject({
      scores: { repr_stage: { stage: 8 }, repr_data: { clicks: 1, held: 1 } },
      blocks: { "29,-57,16": "minecraft:air", "28,-58,16": "minecraft:gold_block" },
    });
  });
}, 240_000);
