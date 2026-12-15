import { expect, it } from "vitest";
import { JavaServer } from "@je2be/bridge";
import { startScenarioJava } from "../../packages/bridge/src/scenario/datapack.ts";
import { javaTicks } from "../../packages/bridge/src/scenario/run.ts";

it("checks signed books by the six Java bookshelf slots", async () => {
  const java = await startScenarioJava({functions: {}}, undefined, JavaServer.startCarpet);
  const shelf = "8 80 10", player = "Librarian";
  const columns = [8.85, 8.5, 8.15];
  const order = [4, 1, 5, 0, 3, 2];
  const component = "minecraft:written_book_content";
  const path = (slot: number, key: string) => `Items[{Slot:${slot}b}].components.${key}`;
  const test = async (condition: string) => {
    expect(await java.exec(`execute ${condition}`), condition).toContain("Test passed");
  };
  const click = async (slot: number) => {
    await java.exec(`player ${player} look at ${columns[slot % 3]} ${slot < 3 ? 80.78 : 80.22} 10.05`);
    await java.exec(`player ${player} use once`);
    await javaTicks(java, 5);
  };
  try {
    await java.exec("tick freeze");
    await java.exec("fill 6 79 6 10 79 10 stone");
    await java.exec(`setblock ${shelf} chiseled_bookshelf[facing=north]`);
    await java.spawnFakePlayer(player, [8.5, 80, 8.5]);
    await java.exec(`gamemode survival ${player}`);
    await javaTicks(java, 12);

    await test(`unless data block ${shelf} ${path(0, component)}`);
    for (const slot of order) {
      expect(await java.exec(`item replace entity ${player} weapon.mainhand with written_book[written_book_content={title:"Title ${slot}",author:"Author ${slot}",pages:[{raw:"Example"}]}]`)).toContain("Replaced");
      await click(slot);
      await test(`if data block ${shelf} ${path(slot, component)}{author:"Author ${slot}"}`);
    }
    for (const slot of order) {
      await test(`if data block ${shelf} ${path(slot, '"' + component + '"')}{author:"Author ${slot}",title:{raw:"Title ${slot}"}}`);
      await test(`unless data block ${shelf} ${path(slot, component)}{author:"Author ${(slot + 1) % 6}"}`);
    }

    await java.exec(`clear ${player}`);
    await click(4);
    await test(`unless data block ${shelf} ${path(4, component)}`);
    await test(`if data block ${shelf} ${path(5, component)}{author:"Author 5"}`);
    await test(`if data entity ${player} Inventory[{"id":"minecraft:written_book"}].components.${component}{author:"Author 4",title:{raw:"Title 4"}}`);
  } finally {
    await java.stop();
  }
});
