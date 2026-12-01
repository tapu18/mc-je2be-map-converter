import { expect, it } from "vitest";
import { JavaServer } from "./index.ts";

it("moves and uses a Carpet fake player and dumps its inventory after give and clear", async () => {
  const java = await JavaServer.startCarpet();
  try {
    const name = "Je2beBot";
    const id = await java.spawnFakePlayer(name, [2.5, -60, 2.5]);
    await java.exec(`give ${name} minecraft:diamond 5`);
    const given = await java.dump({ players: [id] });
    expect(given.players?.[id]).toMatchObject({ Inventory: [{ id: "minecraft:diamond", count: 5 }] });

    await java.moveFakePlayer(name, [5.5, -60, 5.5]);
    await java.exec(`clear ${name} minecraft:diamond 2`);
    const cleared = await java.dump({ players: [id] });
    expect(cleared.players?.[id]).toMatchObject({
      Pos: [5.5, -60, 5.5],
      Inventory: [{ id: "minecraft:diamond", count: 3 }],
    });

    await java.exec("setblock 6 -60 5 minecraft:lever[face=floor]");
    await java.rightClickFakePlayer(name, [6.5, -60, 5.5]);
    await expect.poll(() => java.exec("execute if block 6 -60 5 minecraft:lever[powered=true]")).toMatch(/Test passed/);
  } finally {
    await java.stop();
  }
});
