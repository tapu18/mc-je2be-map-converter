import { world, type Block, type Container, type ItemStack } from "@minecraft/server";
import {
  child, componentStackSpec, copyNbt, equalNbt, nbt, nbtOrigin,
  type BlockNbtRead, type ContainerPlacement, type ExecutionHost, type ExecutionResult, type ItemBlocks, type NbtCompound, type NbtTag, type Position, type TextFormat,
} from "@je2be/core/host";
import { buildStack } from "./item-command.ts";
import { itemLore, setItemLore, stackCodec, storedItemComponents, storeItemComponents } from "./item-nbt.ts";
import { containerLock, isComparableLock, setContainerLock } from "./container-locks.ts";
import { bedrockDimension } from "./native.ts";
import { editLoadBlock, loadBlockRoot, loadBlockType } from "./load-blocks.ts";
import { awaitsLoot, forgetSavedLoot } from "./saved-loot.ts";
import { isMovingBlock, movingPistonRoot, UnreadableMovingBlock } from "./moving-pistons.ts";
import { potItem, potType, UnreadablePot } from "./decorated-pot.ts";
import { bookshelfItems, bookshelfType, writtenBookContent } from "./bookshelf.ts";

const fail = (error: string) => ({success: false as const, error});
const saved = {success: true, result: 1} as const;
const unsupported = (reason: string): never => { throw Error("unsupported block NBT: " + reason); };
const at = (dimension: string, [x, y, z]: Position) => world.getDimension(bedrockDimension(dimension)).getBlock({x, y, z});

/** Java keeps these blocks' single item under another key (`RecordItem`, `Book`). */
const withoutItems = new Set(["minecraft:jukebox", "minecraft:lectern"]);
/** Java 26.3 writes no empty `Items` list for shulker boxes. */
const omitsEmptyItems = (block: Block) => block.typeId.endsWith("shulker_box");
/** The Bedrock slot of each Java slot, where the two editions order them differently. */
const slotOrder = new Map([["minecraft:brewing_stand", [1, 2, 3, 0, 4]]]);

type Slots = {size: number; get(slot: number): ItemStack | undefined; set(slot: number, stack: ItemStack | undefined): void};
function javaSlots(block: Block): Slots | undefined {
  const container: Container | undefined = withoutItems.has(block.typeId) ? undefined : block.getComponent("minecraft:inventory")?.container;
  // Java stores each half of a double chest separately. Which half Bedrock puts first depends on the order the halves
  // were placed in, which the Script API does not tell (#889).
  if (!container || container.size > 27) return;
  const order = slotOrder.get(block.typeId);
  const native = (slot: number) => order?.[slot] ?? slot;
  return {size: container.size, get: slot => container.getItem(native(slot)), set: (slot, stack) => container.setItem(native(slot), stack)};
}

const numeric = (tag: NbtTag | undefined): number | undefined =>
  tag && (typeof tag.value === "number" || typeof tag.value === "bigint") ? Math.trunc(Number(tag.value)) : undefined;

/** Sign wax is the only writable block NBT besides container items. */
export const blockNbtStore: NonNullable<ExecutionHost["blockNbtStore"]> = (dimension, position, path) => {
  const block = at(dimension, position);
  if (!block) return fail("block NBT store target is not loaded");
  const [first] = path;
  if (path.length !== 1 || first?.kind !== "key" || first.key !== "is_waxed") return fail("unsupported block NBT: writable paths are sign is_waxed and container Items");
  const sign = block.getComponent("minecraft:sign");
  if (!sign) return fail("block NBT store target is not a sign");
  return value => { sign.setWaxed(Number(value.value) !== 0); return saved; };
};

export function blockNbt(itemIds: ReadonlyMap<string, string>) {
  const {toJava, bedrockId, stackNbt} = stackCodec(itemIds);
  // An item without a Java row keeps its Bedrock ID, so that the other slots stay readable and it can still be moved.
  const entry = (stack: ItemStack, slot?: number) => stackNbt(stack, slot, toJava.get(stack.typeId) ?? stack.typeId);
  /** An entry with the components that can be read but not written back. */
  function readEntry(stack: ItemStack, slot?: number): NbtCompound {
    const item = entry(stack, slot), book = writtenBookContent(stack);
    if (!book) return item;
    const components = child(item, "components");
    if (components?.type === "compound") components.value.set("minecraft:written_book_content", book);
    else item.value.set("components", nbt.compound({"minecraft:written_book_content": book}));
    return item;
  }

  /** The optional position adds coordinates to Java block entity queries that expose them. */
  function virtual(block: Block, position?: Position, editing = false): NbtCompound | undefined {
    const load = loadBlockRoot(block);
    if (load) {
      if (position) for (const [axis, key] of ["x", "y", "z"].entries()) load.value.set(key, nbt.int(position[axis]!));
      return load;
    }
    if (isMovingBlock(block)) {
      const root = movingPistonRoot(block);
      if (position) for (const [axis, key] of ["x", "y", "z"].entries()) root.value.set(key, nbt.int(position[axis]!));
      return root;
    }
    const shelf = block.typeId === bookshelfType;
    const books = shelf ? bookshelfItems(block) : undefined;
    if (shelf && !books) return;
    const sign = block.getComponent("minecraft:sign");
    const slots = shelf ? undefined : javaSlots(block);
    const pot = block.typeId === potType;
    if (!books && !sign && !slots && !pot && !withoutItems.has(block.typeId)) return;
    const root = nbt.compound({});
    if (position) for (const [axis, key] of ["x", "y", "z"].entries()) root.value.set(key, nbt.int(position[axis]!));
    if (sign) root.value.set("is_waxed", nbt.byte(Number(sign.isWaxed)));
    if (books) root.value.set("Items", nbt.list("compound", books));
    if (pot) {
      const stack = potItem(block);
      if (stack) root.value.set("item", readEntry(stack));
    }
    const waiting = !!slots && awaitsLoot(block);
    if (slots) {
      const items: NbtTag[] = [];
      for (let slot = 0; slot < slots.size && !waiting; slot++) {
        const stack = slots.get(slot);
        if (stack) items.push(editing ? entry(stack, slot) : readEntry(stack, slot));
      }
      if (!waiting && (items.length || !omitsEmptyItems(block))) root.value.set("Items", nbt.list("compound", items));
      const lock = containerLock(block);
      if (lock) root.value.set("lock", lock);
    }
    return root;
  }

  /** The stack for one entry of an edited list, or undefined for an entry Java drops. */
  function stackFor(tag: NbtCompound, json: boolean, blocks?: ItemBlocks): ItemStack | undefined {
    const id = child(tag, "id");
    if (id?.type !== "string") return;
    const components = child(tag, "components");
    const written = components?.type === "compound" ? components : nbt.compound({});
    const origin = nbtOrigin(tag) as ItemStack | undefined;
    const before = origin && entry(origin, 0);
    const beforeId = before && child(before, "id")!.value;
    const javaId = id.value.includes(":") ? id.value : "minecraft:" + id.value;
    const spec = (value: NbtCompound) => {
      const result = componentStackSpec(javaId, value, json, id => blocks?.[id]);
      return typeof result === "string" ? unsupported(result) : result;
    };
    let stack: ItemStack;
    const previous = before && child(before, "components");
    if (!origin || beforeId !== javaId || previous && !components) {
      const kept = nbt.compound({}), fresh = nbt.compound({});
      const held = origin && beforeId !== javaId ? storedItemComponents(origin).value : undefined;
      for (const [name, value] of written.value) {
        const known = held?.get(name);
        (known && equalNbt(known, value) ? kept : fresh).value.set(name, value);
      }
      stack = buildStack(spec(fresh), bedrockId);
      // Java keeps the components when only the ID changes; the projection does not list names and lore.
      if (origin && beforeId !== javaId) {
        if (stack.nameTag === undefined && origin.nameTag !== undefined) stack.nameTag = origin.nameTag;
        if (!itemLore(stack).length) setItemLore(stack, itemLore(origin));
      }
      if (kept.value.size) {
        const stored = storedItemComponents(stack);
        for (const [name, value] of kept.value) stored.value.set(name, value);
        storeItemComponents(stack, stored);
      }
    } else {
      stack = origin.clone();
      const old = previous?.type === "compound" ? previous.value : new Map<string, NbtTag>();
      const changed = nbt.compound({});
      for (const [name, value] of written.value) {
        const known = old.get(name);
        if (!known || !equalNbt(known, value)) changed.value.set(name, value);
      }
      const removed = [...old.keys()].filter(name => !written.value.has(name));
      if (removed.includes("minecraft:damage")) changed.value.set("minecraft:damage", nbt.int(0));
      if (changed.value.size) {
        const edits = spec(changed), itemName = old.get("minecraft:item_name");
        // Java shows item_name only without a custom_name. The stack's name is a custom one unless item_name gave it.
        const custom = stack.nameTag !== undefined && stack.nameTag !== (itemName && spec(nbt.compound({"minecraft:item_name": itemName})).name);
        if (custom && !child(changed, "minecraft:custom_name") && !child(changed, "custom_name")) delete edits.name;
        stack = buildStack(edits, bedrockId, stack);
      }
      const stored = storedItemComponents(stack);
      if (removed.filter(name => stored.value.delete(name)).length) storeItemComponents(stack, stored);
    }
    // Java's codec reads a missing or out-of-range count as one.
    const count = numeric(child(tag, "count")) ?? 1;
    const amount = count < 1 || count > 99 ? 1 : count;
    if (amount > stack.maxAmount) return unsupported(`count ${amount} exceeds the Bedrock maximum stack size of ${javaId}`);
    if (stack.amount !== amount) stack.amount = amount;
    return stack;
  }

  function edit(dimension: string, position: Position, change: (root: NbtCompound) => ExecutionResult, format: TextFormat, blocks?: ItemBlocks): ExecutionResult {
    const block = at(dimension, position);
    if (block?.typeId === loadBlockType) return editLoadBlock(block, change);
    const slots = block && javaSlots(block);
    if (!slots) return fail("the target block is not loaded or exposes no single container to the Script API");
    const root = virtual(block, position, true)!;
    const before = new Map<number, NbtTag>();
    const listed = child(root, "Items");
    for (const tag of listed?.type === "list" ? listed.value : []) before.set(numeric(child(tag, "Slot"))!, copyNbt(tag));
    const result = change(root);
    if (!result.success) return result;
    // Checked before the container changes: a lock the pack cannot compare throws here.
    const saveLock = setContainerLock(block, child(root, "lock"), format === "json", itemIds);

    // Java's table wins over written items, which are lost (docs/findings, #1199).
    if (awaitsLoot(block)) { saveLock(); return result; }

    const after = child(root, "Items");
    const next = new Map<number, NbtCompound>();
    for (const tag of after?.type === "list" ? after.value : []) {
      if (tag.type !== "compound") continue;
      const slot = (numeric(child(tag, "Slot")) ?? 0) & 255;
      if (slot < slots.size && child(tag, "id")?.type === "string") next.set(slot, tag);
    }
    // Build every stack before touching the container, so that an unsupported item changes nothing.
    const changes: {slot: number; stack: ItemStack | undefined; old: ItemStack | undefined}[] = [];
    for (let slot = 0; slot < slots.size; slot++) {
      const tag = next.get(slot), old = before.get(slot);
      if (!tag && !old) continue;
      if (tag && old && nbtOrigin(tag) === nbtOrigin(old) && equalNbt(tag, old)) continue;
      changes.push({slot, stack: tag && stackFor(tag, format === "json", blocks), old: old && nbtOrigin(old) as ItemStack});
    }
    const done: typeof changes = [];
    try {
      for (const item of changes) {
        slots.set(item.slot, item.stack);
        done.push(item);
      }
    } catch (error) {
      for (const {slot, old} of done.reverse()) slots.set(slot, old);
      throw error;
    }
    saveLock();
    return result;
  }

  function place(dimension: string, position: Position, placement: ContainerPlacement, format: TextFormat): ExecutionResult {
    const block = at(dimension, position);
    if (!block) return fail("block position not loaded");
    if (placement.mode === "keep" && !block.isAir) return fail("could not set the block");
    const written = child(placement.nbt, "Items");
    const items = nbt.list("compound", written?.type === "list" ? written.value : []);
    const lock = child(placement.nbt, "lock");
    // The converter reports a lock that cannot be compared and the container stays open.
    const locked = lock && isComparableLock(lock, format === "json", itemIds) ? lock : undefined;
    const fill = (root: NbtCompound): ExecutionResult => {
      root.value.set("Items", items);
      if (locked) root.value.set("lock", locked); else root.value.delete("lock");
      return saved;
    };
    if (placement.mode === "replace" && block.matches(placement.id, placement.states)) {
      // Java reloads the block entity of an equal state and succeeds when that changed its data.
      const before = virtual(block);
      forgetSavedLoot(dimension, block.location);
      const filled = edit(dimension, position, fill, format, placement.bedrockBlocks);
      if (!filled.success) return filled;
      const after = virtual(block);
      return before && after && equalNbt(before, after) ? fail("could not set the block") : saved;
    }
    const states = Object.entries(placement.states).map(([key, value]) => `${JSON.stringify(key)}=${JSON.stringify(value)}`);
    const command = `setblock ${position.join(" ")} ${placement.id}${states.length ? ` [${states.join(",")}]` : ""} ${placement.mode}`;
    if (world.getDimension(bedrockDimension(dimension)).runCommand(command).successCount === 0) return fail("could not set the block");
    forgetSavedLoot(dimension, block.location);
    return edit(dimension, position, fill, format, placement.bedrockBlocks);
  }

  return {virtual, edit, place, read: (dimension: string, position: Position): BlockNbtRead => {
    const block = at(dimension, position);
    try { return block && virtual(block, position); } catch (error) {
      if (error instanceof UnreadablePot || error instanceof UnreadableMovingBlock) return fail(error.message);
      throw error;
    }
  }};
}
