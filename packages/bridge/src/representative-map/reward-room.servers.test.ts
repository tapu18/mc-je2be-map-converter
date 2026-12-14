import { expect, test } from "vitest";
import { rewardMap } from "./reward-room.ts";
import { testRoom } from "./room-recording.ts";

test("delivers loot once, calls the four advancement rewards, and opens the exit with the rule enabled", async () => {
  await testRoom(rewardMap, ({ initial, supplied, "repeat-supply": repeated, ate, arrived, defeated, "rule-disabled": disabled, exit }) => {
    expect(initial).toMatchObject({ scores: { repr_stage: { stage: 8 }, repr_reward: {
      supplied: 0, stored: 0, inventory: 0, ate: 0, arrived: 0, defeated: 0, rule: -1,
    } } });
    expect(supplied).toMatchObject({
      scores: { repr_reward: { supplied: 1, stored: 2, inventory: 1, ate: 0, arrived: 0, defeated: 0 } },
      players: { ReprReward: { inventory: { "minecraft:golden_apple": 1, "minecraft:lapis_lazuli": 1 } } },
    });
    expect(repeated).toEqual(supplied);
    expect(ate).toMatchObject({
      scores: { repr_reward: { ate: 1, arrived: 0, defeated: 0 } },
      players: { ReprReward: { inventory: { "minecraft:lapis_lazuli": 1 } } },
    });
    expect(ate?.players?.ReprReward?.inventory).not.toHaveProperty("minecraft:golden_apple");
    expect(arrived).toMatchObject({ scores: { repr_reward: { arrived: 1, defeated: 0 } } });
    expect(defeated).toMatchObject({ scores: { repr_reward: { defeated: 1 } } });
    expect(disabled).toMatchObject({
      scores: { repr_stage: { stage: 8 }, repr_reward: { rule: 0 } }, blocks: { "50,-57,16": "minecraft:iron_block" },
    });
    expect(exit).toMatchObject({
      scores: { repr_stage: { stage: 9 }, repr_reward: { inventory: 1, ate: 1, arrived: 1, defeated: 1, rule: 1 } },
      blocks: { "50,-57,16": "minecraft:air", "51,-58,16": "minecraft:gold_block" },
    });
  });
}, 240_000);
