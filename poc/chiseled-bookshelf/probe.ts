import { Direction, GameMode, ItemStack, system, world, type Block } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import { child, nbt } from "@je2be/core/host";
import { stackSpec } from "../../packages/core/src/features/item/components.ts";
import { buildStack } from "../../packages/runtime-host/src/item-command.ts";
import { storedItemComponents } from "../../packages/runtime-host/src/item-nbt.ts";

const shelfType = "minecraft:chiseled_bookshelf";
const contentKey = "minecraft:written_book_content";
const dimension = () => world.getDimension("overworld");
const origin = {x: 8, y: -59, z: 10};
const copy = {x: 14, y: -59, z: 10};
const target = ({x, y, z}: {x: number; y: number; z: number}) => `${x} ${y} ${z}`;
const state = (block: Block) => block.permutation.getState("books_stored") ?? null;

function signedBook(id: number) {
  const title = `Title ${id}`, author = `Author ${id}`, pages = ["Example"];
  const content = nbt.compound({
    title: nbt.compound({raw: nbt.string(title)}), author: nbt.string(author),
    pages: nbt.list("compound", pages.map(page => nbt.compound({raw: nbt.string(page)}))),
  });
  const spec = stackSpec({
    kind: "item", id: "minecraft:written_book", tag: false, components: [{key: contentKey, value: content}],
  }, 1, false);
  if (typeof spec === "string") throw Error(spec);
  return buildStack(spec.stack, item => item);
}

function describe(stack: ItemStack | undefined) {
  if (!stack) return null;
  const book = stack.getComponent("minecraft:book");
  if (!book) return stack.typeId;
  const stored = child(storedItemComponents(stack), contentKey);
  return {
    type: stack.typeId, author: book.author ?? null, title: book.title ?? null,
    storedAuthor: child(stored, "author")?.value ?? null,
    storedTitle: child(child(stored, "title"), "raw")?.value ?? null,
  };
}

const hit = ({x, y, z}: {x: number; y: number; z: number}) => [x, y, z].map(value => Math.round(value * 100) / 100);
const events: unknown[] = [];
world.beforeEvents.playerInteractWithBlock.subscribe(event => {
  if (event.block.typeId === shelfType) events.push({
    phase: "before", face: event.blockFace, at: hit(event.faceLocation), state: state(event.block), held: describe(event.itemStack),
  });
});
world.afterEvents.playerInteractWithBlock.subscribe(event => {
  if (event.block.typeId === shelfType) events.push({
    phase: "after", face: event.blockFace, at: hit(event.faceLocation), state: state(event.block),
    before: describe(event.beforeItemStack), held: describe(event.itemStack),
  });
});

function probe(label: string, value: unknown) {
  console.log("BOOKSHELF " + JSON.stringify({label, value}));
}

function copied(shelf: Block, mask?: number) {
  const dim = dimension();
  const clone = dim.runCommand(`clone ${target(shelf.location)} ${target(shelf.location)} ${target(copy)}`).successCount;
  const copiedShelf = dim.getBlock(copy)!;
  if (mask !== undefined) copiedShelf.setPermutation(copiedShelf.permutation.withState("books_stored", mask));
  const copyState = state(copiedShelf);
  const nearby = () => dim.getEntities({type: "minecraft:item", location: copy, maxDistance: 3});
  const existing = new Set(nearby().map(entity => entity.id));
  const destroy = dim.runCommand(`setblock ${target(copy)} air destroy`).successCount;
  const spawned = nearby().filter(entity => !existing.has(entity.id));
  const contents = (entities: typeof spawned) => entities.flatMap(entity => {
    const item = describe(entity.getComponent("minecraft:item")?.itemStack);
    return item && typeof item === "object" ? [item] : [];
  });
  // Querying a set of item entities has returned different orders for the same shelf.
  const books = contents(spawned).sort((a, b) => (a.author ?? "").localeCompare(b.author ?? ""));
  const byId = contents([...spawned].sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1)).map(item => item.author);
  for (const entity of spawned) entity.remove();
  return {clone, copyState, destroy, books, byId};
}

async function run() {
  const dim = dimension();
  dim.runCommand("fill 6 -60 6 16 -60 12 stone");
  dim.runCommand(`setblock ${target(origin)} ${shelfType} ["direction"=2]`);
  const shelf = dim.getBlock(origin)!;
  const inspect = () => ({
    states: shelf.permutation.getAllStates(),
    hasInventoryComponent: shelf.getComponents().some(component => component.typeId === "minecraft:inventory"),
    inventory: shelf.getComponent("minecraft:inventory")?.container?.size ?? null,
  });
  probe("empty", inspect());
  const book = signedBook(9);
  try {
    book.setDynamicProperty("je2be:item_components", "probe");
    probe("dynamic property", {stackable: book.isStackable, maxAmount: book.maxAmount, read: book.getDynamicProperty("je2be:item_components")});
  } catch (error) {
    probe("dynamic property", {stackable: book.isStackable, maxAmount: book.maxAmount, error: String(error)});
  }
  const spawn = {x: 8.5, y: -59, z: 8.5};
  const player = spawnSimulatedPlayer({...spawn, dimension: dim}, "Librarian", GameMode.Survival);
  await system.waitTicks(10);
  const container = player.getComponent("minecraft:inventory")!.container!;

  async function click(label: string, slot: number, stack?: ItemStack) {
    container.setItem(0, stack);
    const faceLocation = {x: [0.85, 0.5, 0.15][slot % 3]!, y: slot < 3 ? 0.22 : 0.78, z: 0};
    player.teleport(spawn, {facingLocation: {x: origin.x + faceLocation.x, y: origin.y + faceLocation.y, z: origin.z}});
    await system.waitTicks(2);
    events.length = 0;
    const nearby = () => dim.getEntities({type: "minecraft:item", location: origin, maxDistance: 3});
    const existing = new Set(nearby().map(entity => entity.id));
    const before = state(shelf), heldBefore = describe(container.getItem(0));
    const response = stack
      ? player.useItemInSlotOnBlock(0, origin, Direction.North, faceLocation)
      : player.interact();
    await system.waitTicks(10);
    const drops = nearby().filter(entity => !existing.has(entity.id));
    const dropped = drops.map(entity => describe(entity.getComponent("minecraft:item")?.itemStack));
    for (const entity of drops) entity.remove();
    probe(label, {slot, before, after: state(shelf), heldBefore, heldAfter: describe(container.getItem(0)), dropped, response, events: [...events]});
  }

  for (const slot of [4, 1, 5, 0, 3, 2]) await click(`insert ${slot}`, slot, signedBook(slot));
  probe("full", inspect());
  probe("full copy", copied(shelf));
  probe("full copy again", copied(shelf));
  probe("copy with one occupancy bit", copied(shelf, 2));
  await click("empty hand via interact", 4);
  await click("remove 4 with a book in hand", 4, signedBook(6));
  probe("sparse copy", copied(shelf));
  await click("put a different author in slot 4", 4, signedBook(6));
  probe("updated copy with the same mask", copied(shelf));
  player.remove();
}

system.afterEvents.scriptEventReceive.subscribe(({id}) => {
  if (id === "probe:bookshelf") void run()
    .catch(error => console.log("BOOKSHELF_ERROR " + JSON.stringify({error: String(error), stack: error.stack})))
    .finally(() => console.log("BOOKSHELF_DONE"));
});
