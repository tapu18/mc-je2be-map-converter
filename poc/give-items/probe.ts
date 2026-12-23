// `scriptevent probe:give` を受けて、対応表の ID ごとに BE の give を試し、中身のない署名済みの本の作り方を調べる（#1231）。
import { GameMode, ItemStack, system, world, type Container } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

declare const GIVE_ITEMS: Item[];
export interface Item { id: string; data: number }
/** `syntax`: give cannot name the ID. `failed`: another command error. `missing`: it succeeds without giving the item. */
export interface Row { id: string; data: number; outcome: "syntax" | "failed" | "missing"; detail?: string }

const attempt = <T>(run: () => T): T | string => { try { return run(); } catch (error) { return String(error); } };

/** What the inventory holds after the stack went in, as the runtime's `give` reads it. */
function held(inventory: Container, make: () => ItemStack) {
  inventory.clearAll();
  return attempt(() => {
    const stack = make();
    for (const amount of [1, 2]) {
      const part = stack.clone();
      part.amount = amount;
      inventory.addItem(part);
    }
    const slots = Array.from({length: inventory.size}, (_, index) => inventory.getItem(index)).filter(item => item !== undefined);
    return slots.map(item => {
      const book = item.getComponent("minecraft:book");
      return {id: item.typeId, amount: item.amount, max: item.maxAmount, signed: book?.isSigned, title: book?.title, author: book?.author, pages: book?.contents};
    });
  });
}

function signed(title: string, author: string, pages?: string[]) {
  const stack = new ItemStack("minecraft:writable_book"), book = stack.getComponent("minecraft:book")!;
  if (pages) book.setContents(pages);
  book.signBook(title, author);
  return stack;
}

async function probe() {
  const dimension = world.getDimension("overworld");
  const player = spawnSimulatedPlayer({x: 8.5, y: -60, z: 8.5, dimension}, "Taker", GameMode.Survival);
  await system.waitTicks(10);
  const inventory = player.getComponent("minecraft:inventory")!.container!;
  let given = 0;
  for (const [index, {id, data}] of GIVE_ITEMS.entries()) {
    if (index % 25 === 0) await system.waitTicks(1);
    const report = (outcome: Row["outcome"], detail?: string) => console.log("GIVE_ROW " + JSON.stringify({id, data, outcome, ...(detail && {detail})} satisfies Row));
    inventory.clearAll();
    const result = attempt(() => dimension.runCommand(`give Taker ${id} 1 ${data}`).successCount);
    if (typeof result === "string") report(result.includes("Syntax error") ? "syntax" : "failed", result.includes("Syntax error") ? undefined : result);
    else if (inventory.getItem(0)?.typeId !== id) report("missing", inventory.getItem(0)?.typeId);
    else given++;
  }
  const books = {
    "new ItemStack(written_book)": held(inventory, () => new ItemStack("minecraft:written_book")),
    'signBook("", "")': held(inventory, () => signed("", "")),
    'setContents([]), signBook("", "")': held(inventory, () => signed("", "", [])),
    'signBook(" ", "")': held(inventory, () => signed(" ", "")),
    'signBook("T", "A")': held(inventory, () => signed("T", "A")),
  };
  console.log("GIVE_DONE " + JSON.stringify({given, books}));
}

system.afterEvents.scriptEventReceive.subscribe(({id}) => {
  if (id === "probe:give") probe().catch(error => console.error("GIVE_FAILED " + error));
});
