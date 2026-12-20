import { world, type Block, type ItemStack, type Vector3 } from "@minecraft/server";
import {
  containerLockKey, deserializeStorage, dimensionId, equalNbt, lockFamily, lockTest, matchesItem, normalizeLock, serializeStorage,
  type ContainerLock, type ContainerLockTable, type ItemTest, type NbtCompound, type NbtTag, type Position,
} from "@je2be/core/host";
import { contains, position, writesBlocks, writtenBounds } from "./block-writes.ts";
import { attempt } from "./host-result.ts";
import { predicateComponents } from "./item-nbt.ts";
import { bedrockDimension } from "./native.ts";

// The `lock` of containers (#1031). Bedrock containers have none, so the pack holds the values and cancels the click.

const prefix = "je2be:container_lock:";
type Save = (key: string, value: string | undefined) => void;
interface Entry extends ContainerLock { nbt: NbtCompound; test: ItemTest }

function parse(lock: ContainerLock): Entry {
  const value = deserializeStorage(lock.lock);
  return {...lock, nbt: value, test: lockTest(value, lock.json === true)};
}

/**
 * Locks from the converter plus the changes of this world. A change is stored in a dynamic property per position
 * ("null" removes a converted lock), so it survives a restart.
 */
export class ContainerLockRegistry {
  private readonly initial: ReadonlySet<string>;
  private readonly locks = new Map<string, Entry>();
  /** The position of a locked half by the key of the other half of its large chest. */
  private readonly partners = new Map<string, string>();
  private readonly save: Save;
  private swept: string[] = [];

  constructor(initial: ContainerLockTable, stored: Iterable<[string, string]>, save: Save) {
    this.initial = new Set(initial.map(([key]) => key));
    this.save = save;
    for (const [key, lock] of initial) this.put(key, parse(lock));
    for (const [key, value] of stored) {
      const lock = JSON.parse(value) as ContainerLock | null;
      this.put(key, lock ? parse(lock) : undefined);
    }
  }
  private put(key: string, entry: Entry | undefined): void {
    const before = this.locks.get(key)?.partner;
    if (before) this.partners.delete(containerLockKey(key.split(" ")[0]!, before));
    if (entry) this.locks.set(key, entry); else this.locks.delete(key);
    if (entry?.partner) this.partners.set(containerLockKey(key.split(" ")[0]!, entry.partner), key);
  }
  get size(): number { return this.locks.size; }
  keys(): IterableIterator<string> { return this.locks.keys(); }
  get(key: string): Entry | undefined { return this.locks.get(key); }
  /** The lock of the other half of a large chest. */
  partnerKey(key: string): string | undefined { return this.partners.get(key); }
  set(key: string, entry: Entry | undefined): void {
    if (!entry && !this.locks.has(key)) return;
    this.put(key, entry);
    const {nbt: _nbt, test: _test, ...lock} = entry ?? {nbt: undefined, test: undefined};
    this.save(prefix + key, entry ? JSON.stringify(lock) : this.initial.has(key) ? "null" : undefined);
  }
  /** The next positions to look at, in turns. */
  next(count: number): string[] {
    if (!this.swept.length) this.swept = [...this.locks.keys()];
    return this.swept.splice(0, count);
  }
}

let registry: ContainerLockRegistry | undefined;
export function setContainerLockRegistry(value: ContainerLockRegistry | undefined): void { registry = value; }
export function* storedContainerLocks(): Generator<[string, string]> {
  for (const id of world.getDynamicPropertyIds()) {
    const value = id.startsWith(prefix) ? world.getDynamicProperty(id) : undefined;
    if (typeof value === "string") yield [id.slice(prefix.length), value];
  }
}

const keyAt = (dimension: string, {x, y, z}: Vector3) => containerLockKey(dimensionId(dimension), [x, y, z]);
const keyOf = (block: Block) => keyAt(block.dimension.id, block.location);

/** The lock at a key. One whose container is gone is removed. */
function entryAt(key: string, block: Block): Entry | undefined {
  const entry = registry?.get(key);
  if (!entry || lockFamily(block.typeId) === entry.id) return entry;
  registry!.set(key, undefined);
}

/** A copy of the value that Java saves for the container. */
export function containerLock(block: Block): NbtCompound | undefined {
  const entry = registry?.size ? entryAt(keyOf(block), block) : undefined;
  return entry && deserializeStorage(entry.lock);
}

const comparableTest = (lock: NbtCompound, json: boolean, itemIds: ReadonlyMap<string, string>): ItemTest => {
  const test = lockTest(lock, json);
  for (const id of test.items ?? []) if (!itemIds.has(id)) throw Error(`no unambiguous Bedrock item mapping for ${id}`);
  return test;
};
export function isComparableLock(tag: NbtTag, json: boolean, itemIds: ReadonlyMap<string, string>): boolean {
  const lock = normalizeLock(tag, json);
  return !lock || attempt(() => comparableTest(lock, json, itemIds)).ok;
}

/** Check a written lock and return the change. An unsupported condition throws, so that the command fails as a whole. */
export function setContainerLock(block: Block, tag: NbtTag | undefined, json: boolean, itemIds: ReadonlyMap<string, string>): () => void {
  const key = keyOf(block), before = registry?.get(key), lock = normalizeLock(tag, json);
  if (lock && before && equalNbt(lock, before.nbt)) return () => {};
  if (!lock) return () => registry?.set(key, undefined);
  let test: ItemTest;
  try { test = comparableTest(lock, json, itemIds); }
  catch (error) { throw Error(`unsupported block NBT: lock condition: ${(error as Error).message}`); }
  const entry: Entry = {
    id: lockFamily(block.typeId), lock: serializeStorage(lock), ...(json && {json}), ...(before?.partner && {partner: before.partner}), nbt: lock, test,
  };
  return () => registry?.set(key, entry);
}

/** The lock of a container that a template brought (#1067). `structure load` has removed the one before. */
export function placeContainerLock(dimension: string, at: Vector3, lock: ContainerLock): void {
  registry?.set(keyAt(dimension, at), parse(lock));
}

/**
 * Follow the locks through a delegated block write. Call the result after the command. Java keeps the lock when the
 * block type stays, except in `destroy` mode, and `clone` copies the lock of the source block.
 */
export function trackLockedBlocks(dimension: string, origin: Position | undefined, command: string): (() => void) | undefined {
  const locks = registry;
  if (!locks?.size || !writesBlocks(command)) return;
  const bounds = writtenBounds(origin, command), scope = dimensionId(dimension) + " ";
  const at = (key: string) => key.slice(scope.length).split(" ").map(Number) as [number, number, number];
  const typeAt = ([x, y, z]: readonly number[]) => {
    const read = attempt(() => world.getDimension(dimension).getBlock({x: x!, y: y!, z: z!})?.typeId);
    return read.ok && read.value !== undefined ? lockFamily(read.value) : undefined;
  };
  const here = [...locks.keys()].filter(key => key.startsWith(scope));
  const written = new Set(here.filter(key => !bounds || bounds.some(box => contains(box, at(key)))));
  const tokens = command.split(" ");
  // Java's destroy mode breaks the old block first; a placed structure brings its own block entities.
  const replaces = /(?:^| run )structure load /.test(command) || /^(?:setblock|fill) /.test(command) && tokens.includes("destroy", 4);
  const copies = new Map<string, {source: string | undefined; lock: Entry | undefined}>();
  if (tokens[0] === "clone" && bounds) {
    const a = position(tokens.slice(1), origin)!, b = position(tokens.slice(4), origin)!, to = bounds[0]!;
    const offset = to.from.map((n, i) => n - Math.min(a[i]!, b[i]!));
    const source = {from: a, to: b};
    const shift = (pos: readonly number[], sign: number) => pos.map((n, i) => n + sign * offset[i]!) as [number, number, number];
    const targets = new Set([...written].filter(key => contains(to, at(key))));
    for (const key of here) if (contains(source, at(key))) targets.add(scope + shift(at(key), 1).join(" "));
    for (const key of targets) {
      const from = shift(at(key), -1), type = typeAt(from), lock = locks.get(scope + from.join(" "));
      copies.set(key, {source: type, lock: lock?.id === type ? lock : undefined});
    }
  }
  if (!written.size && !copies.size) return;
  return () => {
    for (const key of written) {
      const type = typeAt(at(key));
      if (type !== undefined && (replaces || type !== locks.get(key)?.id)) locks.set(key, undefined);
    }
    for (const [key, {source, lock}] of copies) {
      // A masked or filtered clone leaves the block, and so its lock, where the types differ.
      if (source === undefined || typeAt(at(key)) !== source) continue;
      const {partner: _partner, ...copy} = lock ?? {};
      locks.set(key, lock && copy as Entry);
    }
  };
}

/** Find containers that vanished without an event, such as by a command block that runs in Bedrock. */
export function sweepContainerLocks(count = 8): void {
  if (!registry?.size) return;
  for (const key of registry.next(count)) {
    const [dimension, x, y, z] = key.split(" ") as [string, string, string, string];
    const block = attempt(() => world.getDimension(bedrockDimension(dimension)).getBlock({x: Number(x), y: Number(y), z: Number(z)}));
    if (block.ok && block.value) entryAt(key, block.value);
  }
}

export function registerContainerLocks(itemIds: ReadonlyMap<string, string>): void {
  const toJava = new Map(Array.from(itemIds, ([java, bedrock]) => [bedrock, java]));
  const opens = (entry: Entry, stack: ItemStack | undefined) => matchesItem(entry.test, stack && {
    id: toJava.get(stack.typeId) ?? null, count: stack.amount, get components() { return predicateComponents(stack); },
  }) === true;
  world.beforeEvents.playerInteractWithBlock.subscribe(event => {
    if (!registry?.size || event.cancel) return;
    const {block, player, itemStack} = event, key = keyOf(block);
    let locked = registry.get(key);
    // A before event cannot write the property; the sweep removes the lock of a replaced container.
    if (locked && lockFamily(block.typeId) !== locked.id) locked = undefined;
    const other = registry.partnerKey(key) ?? (locked?.partner && containerLockKey(dimensionId(block.dimension.id), locked.partner));
    // The halves count together only while Bedrock still joins them.
    const partner = other && (block.getComponent("minecraft:inventory")?.container?.size ?? 0) > 27 ? registry.get(other) : undefined;
    const locks = [locked, partner].filter(entry => entry !== undefined);
    if (!locks.length) return;
    // Java uses the item first when the player sneaks with an item in hand.
    if (player.isSneaking && itemStack) return;
    if (!locks.every(entry => opens(entry, itemStack))) event.cancel = true;
  });
  const gone = ({block}: {block: Block}) => registry?.set(keyOf(block), undefined);
  world.afterEvents.playerBreakBlock.subscribe(gone);
  world.afterEvents.playerPlaceBlock.subscribe(gone);
  world.afterEvents.blockExplode.subscribe(gone);
}
