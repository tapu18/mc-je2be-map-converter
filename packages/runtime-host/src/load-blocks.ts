import { system, world, type Block, type Vector3 } from "@minecraft/server";
import {
  bedrockTemplate, child, containerLockKey, dimensionId, loadBlockNbt, structureName, templateStructure,
  type ExecutionResult, type LoadBlock, type LoadBlockTable, type NbtCompound, type Position,
} from "@je2be/core/host";
import { contains, writesBlocks, writtenBounds } from "./block-writes.ts";
import { nativeCommand } from "./host-api.ts";
import { attempt } from "./host-result.ts";
import { bedrockDimension } from "./native.ts";
import { loadTemplateContents, templateFrames } from "./template-contents.ts";

// LOAD structure blocks (#1048). The converted blocks have no name, so Bedrock places nothing itself. The pack loads the
// template right after the command that powers the block, as Java does, and polls for levers and other circuits.

export const loadBlockType = "minecraft:structure_block";
const prefix = "je2be:load_block:";
type Save = (key: string, value: string | undefined) => void;
type Changes = Pick<LoadBlock, "name" | "powered">;
interface Entry extends LoadBlock {
  /** Tick from which the redstone reading is trusted again. Undefined until the block is seen loaded. */
  ready?: number | undefined;
  /** Take over the next reading without loading, because the power may be older than the last change. */
  adopt?: boolean;
  /** Every neighbor was read and none powered the block, so power next to it is new even before `ready`. */
  clear?: boolean;
}

/** Blocks from the converter plus the changes of this world, stored per position so that they survive a restart. */
export class LoadBlockRegistry {
  private readonly blocks = new Map<string, Entry>();
  readonly templates: ReadonlyMap<string, string>;
  private readonly save: Save;
  private swept: string[] = [];
  constructor(initial: LoadBlockTable, templates: Iterable<[string, string]>, stored: Iterable<[string, string]>, save: Save) {
    this.templates = new Map(templates);
    this.save = save;
    for (const [key, block] of initial) this.blocks.set(key, {...block});
    for (const [key, value] of stored) {
      const changes = JSON.parse(value) as Changes | null, block = this.blocks.get(key);
      if (!changes) this.blocks.delete(key); else if (block) Object.assign(block, changes);
    }
  }
  get size(): number { return this.blocks.size; }
  keys(): IterableIterator<string> { return this.blocks.keys(); }
  get(key: string): Entry | undefined { return this.blocks.get(key); }
  change(key: string, changes: Partial<Changes>): void {
    const block = this.blocks.get(key);
    if (!block) return;
    const {name, powered} = Object.assign(block, changes);
    this.save(prefix + key, JSON.stringify({name, powered}));
  }
  remove(key: string): void {
    if (this.blocks.delete(key)) this.save(prefix + key, "null");
  }
  /** The next positions to look at, in turns. */
  next(count: number): string[] {
    if (!this.swept.length) this.swept = [...this.blocks.keys()];
    return this.swept.splice(0, count);
  }
}

let registry: LoadBlockRegistry | undefined;
export function setLoadBlockRegistry(value: LoadBlockRegistry | undefined): void { registry = value; }
export function* storedLoadBlocks(): Generator<[string, string]> {
  for (const id of world.getDynamicPropertyIds()) {
    const value = id.startsWith(prefix) ? world.getDynamicProperty(id) : undefined;
    if (typeof value === "string") yield [id.slice(prefix.length), value];
  }
}

const keyAt = (dimension: string, {x, y, z}: Vector3) => containerLockKey(dimensionId(dimension), [x, y, z]);
function parseKey(key: string): {dimension: string; at: Position} {
  const [dimension, ...at] = key.split(" ");
  return {dimension: bedrockDimension(dimension!), at: at.map(Number) as Position};
}
const blockAt = (dimension: string, [x, y, z]: Position): Block | undefined => {
  const read = attempt(() => world.getDimension(dimension).getBlock({x, y, z}));
  return read.ok ? read.value : undefined;
};

/** The block entity data that commands read. */
export function loadBlockRoot(block: Block): NbtCompound | undefined {
  const entry = block.typeId === loadBlockType ? registry?.get(keyAt(block.dimension.id, block.location)) : undefined;
  return entry && loadBlockNbt(entry);
}

export function editLoadBlock(block: Block, change: (root: NbtCompound) => ExecutionResult): ExecutionResult {
  const key = keyAt(block.dimension.id, block.location), root = loadBlockRoot(block);
  if (!root) return {success: false, error: "unsupported block NBT: only LOAD structure blocks of the converted world are held"};
  const result = change(root);
  if (result.success) registry!.change(key, {name: structureName(child(root, "name"))});
  return result;
}

/** Offsets from a power source to the block, in the order Java updates the neighbors of a changed block. */
const faces: readonly Position[] = [[-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1]];
/** Which neighbor powers the block by itself. Redstone is computed a few ticks later, but these are plain block states. */
function directPower(dimension: string, at: Position): number {
  return faces.findIndex(face => {
    const source = blockAt(dimension, at.map((n, i) => n - face[i]!) as Position);
    if (source?.typeId === "minecraft:redstone_torch") {
      // A standing torch powers every side but its support. Torches on walls are left to polling.
      return face[1] !== -1 && ["top", "unknown"].includes(String(source.permutation.getState("torch_facing_direction")));
    }
    return source?.typeId === "minecraft:redstone_block" || source?.typeId === "minecraft:lever" && source.permutation.getState("open_bit") === true;
  });
}

/** A neighbor in a chunk that is not loaded could hold older power. */
const isClear = (dimension: string, at: Position): boolean =>
  faces.every(face => blockAt(dimension, at.map((n, i) => n - face[i]!) as Position)) && directPower(dimension, at) < 0;

/** Ticks until `getRedstonePower` follows a block change. It took 1 or 2, depending on the tick, on BDS 1.26.70.3 (poc/structure-block). */
const settleTicks = 4;
/** Circuits of a chunk that was just loaded start unpowered. */
const loadTicks = 20;
const warned = new Set<string>();
function warn(name: string, reason: string): void {
  if (warned.has(name + reason)) return;
  warned.add(name + reason);
  console.warn(`[je2be] LOAD structure block: ${name}: ${reason}`);
}

function load(key: string, entry: Entry): void {
  registry!.change(key, {powered: true});
  if (!entry.name) return;
  const template = registry!.templates.get(entry.name);
  if (template === undefined) return warn(entry.name, "no such template in the converted world");
  // Bedrock keeps item frames as blocks, so another structure leaves them out or turns their items (#1196).
  const id = templateStructure(template, templateFrames(entry.name), entry.ignoreEntities, entry.mirror);
  const structure = attempt(() => world.structureManager.get(id));
  if (!structure.ok || !structure.value) return warn(entry.name, `the pack has no structure ${id}`);
  const {x, y, z} = structure.value.size, {dimension, at} = parseKey(key);
  const {dx, dz, rotation, mirror} = bedrockTemplate([x, y, z], entry.rotation, entry.mirror);
  const origin = at.map((n, i) => n + entry.offset[i]!) as Position;
  const to = [origin[0] + dx, origin[1], origin[2] + dz];
  const result = nativeCommand(dimension, `structure load "${id}" ${to.join(" ")} ${rotation} ${mirror} ${!entry.ignoreEntities} true`, "synchronous");
  if (!result.ok) return warn(entry.name, result.error.message);
  if (result.value.status === "known" && !result.value.successCount) return warn(entry.name, "structure load failed");
  loadTemplateContents(key, {name: entry.name, dimension, origin, rotation: entry.rotation, mirror: entry.mirror, ignoreEntities: entry.ignoreEntities});
}

/** Follow the power of LOAD blocks through a delegated block write. Call the result after the command. */
export function trackLoadBlocks(dimension: string, origin: Position | undefined, command: string): (() => void) | undefined {
  if (!registry?.size || !writesBlocks(command)) return;
  const blocks = registry, bounds = writtenBounds(origin, command), scope = dimensionId(dimension) + " ";
  const touched = [...blocks.keys()].filter(key => {
    if (!key.startsWith(scope)) return false;
    const {at} = parseKey(key);
    return !bounds || [[0, 0, 0], ...faces].some(face => bounds.some(box => contains(box, at.map((n, i) => n - face[i]!))));
  }).map(key => ({key, ...parseKey(key)})).map(site => ({...site, before: directPower(site.dimension, site.at)}));
  if (!touched.length) return;
  return () => {
    const firing: {key: string; order: number}[] = [];
    for (const {key, dimension, at, before} of touched) {
      const entry = blocks.get(key), block = blockAt(dimension, at);
      if (!entry || !block) continue;
      if (block.typeId !== loadBlockType) { blocks.remove(key); continue; }
      const after = directPower(dimension, at);
      if (before < 0 === after < 0) continue;
      entry.ready = system.currentTick + settleTicks;
      entry.adopt = after < 0;
      entry.clear = isClear(dimension, at);
      if (after < 0) blocks.change(key, {powered: false});
      else if (!entry.powered) firing.push({key, order: after});
    }
    for (const {key} of firing.sort((a, b) => a.order - b.order)) {
      const entry = blocks.get(key);
      if (entry && !entry.powered) load(key, entry);
    }
  };
}

/** Another block is at the position now. */
export function forgetLoadBlock(dimension: string, at: Vector3): void { registry?.remove(keyAt(dimension, at)); }

/** Load blocks that a circuit, a player or a Bedrock command block powered, and forget blocks that are gone. */
export function sweepLoadBlocks(count = 16): void {
  if (!registry?.size) return;
  for (const key of registry.next(count)) {
    const entry = registry.get(key), {dimension, at} = parseKey(key);
    if (!entry) continue;
    const block = blockAt(dimension, at);
    if (!block) { entry.ready = undefined; continue; }
    if (block.typeId !== loadBlockType) { registry.remove(key); continue; }
    if (entry.ready === undefined) { entry.ready = system.currentTick + loadTicks; entry.adopt = true; entry.clear = isClear(dimension, at); }
    if (system.currentTick < entry.ready) {
      if (entry.powered || !entry.clear || directPower(dimension, at) < 0) continue;
      entry.ready = system.currentTick + settleTicks;
      entry.adopt = false;
      load(key, entry);
      continue;
    }
    const power = attempt(() => block.getRedstonePower());
    const on = power.ok && (power.value ?? 0) > 0 || (entry.powered || !!entry.adopt) && directPower(dimension, at) >= 0;
    const adopt = entry.adopt;
    entry.adopt = false;
    if (on === entry.powered) continue;
    if (on && !adopt) load(key, entry); else registry.change(key, {powered: on});
  }
}
