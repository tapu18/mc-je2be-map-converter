import { system, world, type Block, type ItemStack, type Vector3 } from "@minecraft/server";
import { nbt, type NbtCompound, type Position } from "@je2be/core/host";
import { attempt } from "./host-result.ts";

export const bookshelfType = "minecraft:chiseled_bookshelf";
const propertyPrefix = "je2be:bookshelf/";
const contentKey = "minecraft:written_book_content";
// Bedrock's low three bits are the bottom row. Java numbers the top row first (#1037).
const slotBits = [8, 16, 32, 1, 2, 4];
type Book = {id: string; author?: string; title?: string};
type Shelf = {mask: number; direction: number; books: (Book | null)[]};
type Interaction = {player: string; mask: number; direction: number; book: Book | undefined; confirmed: boolean; ambiguous: boolean};

const shelves = new Map<string, Shelf>();
const pending = new Map<string, Interaction>();
const dirty = new Set<string>();
const dimensionId = (id: string) => id.replace(/^minecraft:/, "");
const keyAt = (dimension: string, {x, y, z}: Vector3) => `${dimensionId(dimension)}/${x}/${y}/${z}`;
const keyOf = (block: Block) => keyAt(block.dimension.id, block.location);

function save(key: string, shelf?: Shelf) {
  if (shelf) shelves.set(key, shelf);
  else if (!shelves.delete(key)) return;
  if (dirty.size === 0) system.run(() => {
    for (const changed of dirty) {
      const value = shelves.get(changed);
      world.setDynamicProperty(propertyPrefix + changed, value && JSON.stringify(value));
    }
    dirty.clear();
  });
  dirty.add(key);
}

function invalidate(key: string) {
  pending.delete(key);
  save(key);
}

function state(block: Block) {
  if (!block.isValid || block.typeId !== bookshelfType) return;
  const {books_stored: mask, direction} = block.permutation.getAllStates();
  if (typeof direction === "number" && typeof mask === "number" && Number.isInteger(mask) && mask >= 0 && mask <= 63) {
    return {mask, direction};
  }
}

function bookFrom(stack: ItemStack | undefined): Book | undefined {
  if (!stack) return;
  if (stack.typeId === "minecraft:book" || stack.typeId === "minecraft:writable_book") return {id: stack.typeId};
  if (stack.typeId !== "minecraft:written_book") return;
  const book = stack.getComponent("minecraft:book");
  const author = book?.author, title = book?.title;
  if (typeof author === "string" && typeof title === "string") {
    return {id: stack.typeId, author, title};
  }
}

export function writtenBookContent(stack: ItemStack): NbtCompound | undefined {
  const book = bookFrom(stack);
  return book && content(book);
}

function content(book: Book) {
  if (book.author === undefined || book.title === undefined) return;
  return nbt.compound({author: nbt.string(book.author), title: nbt.compound({raw: nbt.string(book.title)})});
}

function reconcile(key: string, block: Block, expire = false) {
  const click = pending.get(key);
  const observed = state(block);
  if (!observed) {
    if (expire) invalidate(key);
    return;
  }
  const {mask, direction} = observed;
  const previous = shelves.get(key);
  if (click) {
    if (click.direction !== direction) invalidate(key);
    else if (click.mask !== mask && click.confirmed && !click.ambiguous) {
      const slot = slotBits.indexOf(click.mask ^ mask);
      if (slot < 0) invalidate(key);
      else {
        const books = previous?.mask === click.mask && previous.direction === direction ? [...previous.books] : Array<Book | null>(6).fill(null);
        books[slot] = mask & slotBits[slot]! ? click.book ?? null : null;
        pending.delete(key);
        save(key, mask ? {mask, direction, books} : undefined);
      }
    } else if (!expire) return;
    else if (click.ambiguous || click.mask !== mask) invalidate(key);
    else pending.delete(key);
  }
  const saved = shelves.get(key);
  if (saved && (saved.mask !== mask || saved.direction !== direction)) invalidate(key);
  return observed;
}

/** An occupied slot without a confirmed item makes the block NBT unreadable, including for `unless data`. */
export function bookshelfItems(block: Block): NbtCompound[] | undefined {
  const key = keyOf(block), observed = reconcile(key, block);
  if (!observed) return;
  const books = shelves.get(key)?.books;
  const items: NbtCompound[] = [];
  for (const [slot, bit] of slotBits.entries()) {
    if (!(observed.mask & bit)) continue;
    const book = books?.[slot];
    if (!book) return;
    const written = content(book);
    items.push(nbt.compound({
      Slot: nbt.byte(slot), id: nbt.string(book.id), count: nbt.int(1),
      ...(written && {components: nbt.compound({[contentKey]: written})}),
    }));
  }
  return items;
}

export function trackBookshelves() {
  world.afterEvents.worldLoad.subscribe(() => {
    for (const id of world.getDynamicPropertyIds()) {
      if (!id.startsWith(propertyPrefix)) continue;
      const value = world.getDynamicProperty(id);
      if (typeof value !== "string") continue;
      try {
        const shelf = JSON.parse(value) as Shelf;
        if (Number.isInteger(shelf.mask) && shelf.mask > 0 && shelf.mask <= 63 && Number.isInteger(shelf.direction)
          && Array.isArray(shelf.books) && shelf.books.length === 6 && shelf.books.every(book =>
            book === null || typeof book?.id === "string" &&
            (book.id !== "minecraft:written_book" || typeof book.author === "string" && typeof book.title === "string"))) {
          shelves.set(id.slice(propertyPrefix.length), shelf);
        }
      } catch { /* Unreadable metadata leaves the occupied slots unconfirmed. */ }
    }
  });
  world.beforeEvents.playerInteractWithBlock.subscribe(({block, player, itemStack, cancel}) => {
    if (cancel || block.typeId !== bookshelfType) return;
    const key = keyOf(block);
    const observed = reconcile(key, block);
    const current = state(block);
    if (!current) return;
    // A second interaction while the first transition is still pending cannot be attributed to either player.
    const held = attempt(() => bookFrom(itemStack));
    const click: Interaction = {...current, player: player.id, book: held.ok ? held.value : undefined, confirmed: false, ambiguous: !observed};
    if (click.ambiguous) invalidate(key);
    pending.set(key, click);
    system.run(() => { if (pending.get(key) === click) reconcile(key, block, true); });
  });
  world.afterEvents.playerInteractWithBlock.subscribe(({block, player}) => {
    if (block.typeId !== bookshelfType) return;
    const key = keyOf(block);
    const click = pending.get(key);
    if (!click || click.player !== player.id || click.confirmed) {
      invalidate(key);
      return;
    }
    click.confirmed = true;
    reconcile(key, block);
  });
  const replaced = ({block}: {block: Block}) => invalidate(keyOf(block));
  world.afterEvents.playerBreakBlock.subscribe(replaced);
  world.afterEvents.playerPlaceBlock.subscribe(replaced);
  world.afterEvents.blockExplode.subscribe(replaced);
  world.afterEvents.pistonActivate.subscribe(({dimension, piston}) => {
    for (const location of piston.getAttachedBlocksLocations()) invalidate(keyAt(dimension.id, location));
  });
}

export function invalidateBookshelfAt(dimension: string, location: Vector3) {
  invalidate(keyAt(dimension, location));
}

type Bounds = {from: Position; to: Position};
function position(tokens: string[], origin: Position | undefined): Position | undefined {
  if (tokens.length < 3) return;
  const result = tokens.slice(0, 3).map((token, axis) => {
    return Math.floor(token.startsWith("~") ? (origin?.[axis] ?? NaN) + Number(token.slice(1)) : Number(token));
  });
  if (result.every(Number.isFinite)) return result as Position;
}

function affected(origin: Position | undefined, command: string): Bounds[] | undefined {
  // Generated template placement from #1047 can have its own positioned origin.
  const positioned = /^execute positioned (\S+ \S+ \S+) run (structure load .+)$/.exec(command);
  if (positioned) {
    const at = position(positioned[1]!.split(" "), origin);
    return at && affected(at, positioned[2]!);
  }
  const tokens: string[] = command.match(/"[^"]*"|\S+/g) ?? [];
  const [op, mode, id] = tokens;
  if (op === "structure" && mode === "load" && id) {
    const from = position(tokens.slice(3), origin);
    const structure = world.structureManager.get(id.replace(/^"|"$/g, ""));
    if (!from || !structure) return;
    const {x, y, z} = structure.size;
    const size = tokens[6] === "90_degrees" || tokens[6] === "270_degrees" ? [z, y, x] : [x, y, z];
    return [{from, to: from.map((n, i) => n + size[i]! - 1) as Position}];
  }
  const from = position(tokens.slice(1), origin);
  if (!from) return;
  if (op === "setblock") return [{from, to: from}];
  const to = position(tokens.slice(4), origin);
  if (!to) return;
  if (op === "fill") return [{from, to}];
  if (op === "clone") {
    const destination = position(tokens.slice(7), origin);
    if (!destination) return;
    const bounds = [{from: destination, to: destination.map((n, i) => n + Math.abs(from[i]! - to[i]!)) as Position}];
    if (tokens.includes("move", 10)) bounds.push({from, to});
    return bounds;
  }
}

/** Invalidate writes through the converted runtime, even if the new shelf has the same occupancy. */
export function invalidateBookshelvesForCommand(dimension: string, origin: Position | undefined, command: string) {
  if (!shelves.size && !pending.size) return;
  const terminal = command.startsWith("execute ") ? command.split(" run ", 2)[1] : command;
  if (!terminal || !/^(?:setblock |fill |clone |structure load )/.test(terminal)) return;
  let bounds: Bounds[] | undefined;
  try { bounds = affected(origin, command); } catch { /* An unavailable structure asset leaves the extent unknown. */ }
  const prefix = dimensionId(dimension) + "/";
  for (const key of new Set([...shelves.keys(), ...pending.keys()])) {
    if (!key.startsWith(prefix)) continue;
    const coords = key.slice(prefix.length).split("/").map(Number);
    if (!bounds || bounds.some(({from, to}) => coords.every((n, i) =>
      n >= Math.min(from[i]!, to[i]!) && n <= Math.max(from[i]!, to[i]!)))) invalidate(key);
  }
}
