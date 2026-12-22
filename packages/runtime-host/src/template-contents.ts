import { system, world, type Dimension } from "@minecraft/server";
import {
  child, deserializeStorage, paintingBlock, rollLoot, templateFacing, templatePosition, templateYaw,
  type ExecutionResult, type Position, type RuntimeState, type TemplateContainer, type TemplateContents, type TemplateFrameStructures, type TemplateMirror, type TemplateRotation,
} from "@je2be/core/host";
import { placePainting } from "./paintings.ts";
import { placeContainerLock } from "./container-locks.ts";
import { attempt } from "./host-result.ts";
import { placeEntity } from "./restore.ts";

// Entities and container data of a template that a LOAD structure block placed (#1067). `structure load` brings only the
// blocks and the books of lecterns. Java adds the entities and the data in the same command, so this runs right after it.

const prefix = "je2be:load_contents:";
/** Ticks from the chunk load until the blocks of a queued `structure load` are there (poc/structure-block). */
const settleTicks = 20;
/** Marks the displays that stand for item frames (#1203). */
const frameProperty = "je2be:template_frame";
type Save = (key: string, value: string | undefined) => void;

/** One load. `origin` is where Java puts the first block of the unrotated template. */
export interface TemplateLoad {
  name: string;
  dimension: string;
  origin: Position;
  rotation: TemplateRotation;
  mirror: TemplateMirror;
  ignoreEntities: boolean;
}

let contents: ReadonlyMap<string, TemplateContents> = new Map();
let state: RuntimeState | undefined;
let save: Save = () => {};
/** Loads that wait for their chunks, by LOAD block. They survive a restart, as the queued blocks do. */
const pending = new Map<string, {load: TemplateLoad; since?: number | undefined}>();

export function setTemplateContents(values: Iterable<[string, TemplateContents]>, stored: Iterable<[string, string]>, store: Save): void {
  contents = new Map(values);
  save = store;
  pending.clear();
  for (const [key, value] of stored) pending.set(key, {load: JSON.parse(value) as TemplateLoad});
}
export function setTemplateState(value: RuntimeState | undefined): void { state = value; }
export const templateFrames = (name: string): TemplateFrameStructures | undefined => contents.get(name)?.frames;
export function* storedTemplateLoads(): Generator<[string, string]> {
  for (const id of world.getDynamicPropertyIds()) {
    const value = id.startsWith(prefix) ? world.getDynamicProperty(id) : undefined;
    if (typeof value === "string") yield [id.slice(prefix.length), value];
  }
}

const warned = new Set<string>();
function warn(name: string, reason: string): void {
  if (warned.has(name + reason)) return;
  warned.add(name + reason);
  console.warn(`[je2be] LOAD structure block: ${name}: ${reason}`);
}

const shift = (origin: Position, offset: readonly number[]): Position => origin.map((n, i) => n + offset[i]!) as Position;
const blockAt = ({origin, rotation, mirror}: TemplateLoad, pos: Position): Position => shift(origin, templatePosition(pos, rotation, mirror, 0));
const pointAt = ({origin, rotation, mirror}: TemplateLoad, {x, y, z}: {x: number; y: number; z: number}): Position => shift(origin, templatePosition([x, y, z], rotation, mirror, 1));

function isReady(dimension: Dimension, load: TemplateLoad, {entities, containers, paintings = []}: TemplateContents): boolean {
  const places = [...containers.map(({pos}) => blockAt(load, pos)), ...load.ignoreEntities ? [] : [...entities.map(({pos}) => pointAt(load, pos)),
    ...paintings.map(({pos: [x, y, z]}) => pointAt(load, {x, y, z}))]];
  const chunks = new Map(places.map(([x, , z]) => [`${Math.floor(x / 16)} ${Math.floor(z / 16)}`, {x, y: dimension.heightRange.min, z}]));
  return [...chunks.values()].every(at => dimension.isChunkLoaded(at));
}

function fillContainer(load: TemplateLoad, container: TemplateContainer): void {
  const position = blockAt(load, container.pos), {dimension, name} = load, host = state!.host!;
  const [x, y, z] = position, at = `${dimension} ${position.join(" ")}`;
  const check = (what: string, result: ExecutionResult | undefined): boolean => {
    if (result?.success) return true;
    warn(name, `${what} at ${at}: ${result ? result.error : "the host cannot write containers"}`);
    return false;
  };
  if (container.lock) {
    const {partner, ...lock} = container.lock;
    placeContainerLock(dimension, {x, y, z}, {...lock, ...(partner && {partner: shift(position, templatePosition(partner, load.rotation, load.mirror, 0))})});
  }
  const {table} = container;
  if (table !== undefined) {
    // Without a table in the data packs, the container keeps the one of Bedrock that the converter saved in it.
    if (!state!.lootTables.has(table)) return;
    const stacks = rollLoot(state!, table, {dimension, position: position.map(n => n + 0.5) as Position, rotation: [0, 0], anchor: "feet"});
    if (typeof stacks === "string") warn(name, `loot table ${table}: ${stacks}`);
    else check(`loot table ${table}`, host.itemCommand?.({kind: "lootFill", dimension, position, stacks}));
    return;
  }
  if (container.items === undefined) return;
  const items = child(deserializeStorage(container.items), "Items");
  if (items?.type !== "list") return;
  const write = (stacks: typeof items.value) => host.editBlockNbt?.(dimension, position, root => {
    root.value.set("Items", {...items, value: stacks});
    return {success: true, result: 1};
  }, container.json ? "json" : "snbt", container.bedrockBlocks);
  if (write(items.value)?.success) return;
  // One stack that Bedrock rejects must not empty the whole container.
  let written: typeof items.value = [];
  if (!check("container", write(written))) return;
  for (const stack of items.value) if (check(`item ${String(child(stack, "id")?.value)}`, write([...written, stack]))) written = [...written, stack];
}

function restore(load: TemplateLoad, {entities, containers, paintings = []}: TemplateContents): void {
  const {name, dimension} = load, target = world.getDimension(dimension);
  for (const container of containers) {
    const filled = attempt(() => fillContainer(load, container));
    if (!filled.ok) warn(name, filled.error.message);
  }
  if (load.ignoreEntities) return;
  for (const entity of entities) {
    const [x, y, z] = pointAt(load, entity.pos);
    const rot = {x: entity.rot.x, y: templateYaw(entity.rot.y, load.rotation, load.mirror)};
    const guard = (field: string, run: () => void) => {
      const placed = attempt(run);
      if (!placed.ok) warn(name, `${entity.type} ${field}: ${placed.error.message}`);
    };
    // Like the frame blocks (#1196), a frame that is loaded again replaces the one at its place.
    if (entity.frame) guard("frame", () => {
      for (const old of target.getEntities({type: entity.type, location: {x, y, z}, maxDistance: 0.01})) if (old.getDynamicProperty(frameProperty)) old.remove();
    });
    placeEntity({...entity, dimension, pos: {x, y, z}, rot, scores: []}, target, () => undefined, guard,
      entity.frame && (placed => placed.setDynamicProperty(frameProperty, true)));
  }
  // Java turns the painting, puts it into the block that holds the moved center, and centers it there again (#1181).
  for (const painting of paintings) {
    const block = paintingBlock(pointAt(load, {x: painting.pos[0], y: painting.pos[1], z: painting.pos[2]}));
    const placed = attempt(() => {
      const entity = placePainting(target, {variant: painting.variant, facing: templateFacing(painting.facing, load.rotation, load.mirror), block}, painting.tags);
      if (!entity) throw Error(`Bedrock dropped the painting ${painting.variant} at ${block.join(" ")}`);
    });
    if (!placed.ok) warn(name, placed.error.message);
  }
}

/** Add the contents of a template whose blocks were just placed. `key` names the LOAD block. */
export function loadTemplateContents(key: string, load: TemplateLoad): void {
  // A later load from the same block replaces the room that an earlier one still waits for.
  if (pending.delete(key)) save(prefix + key, undefined);
  const found = contents.get(load.name);
  if (!found || !state?.host) return;
  const ready = attempt(() => isReady(world.getDimension(load.dimension), load, found));
  if (ready.ok && ready.value) return restore(load, found);
  pending.set(key, {load});
  save(prefix + key, JSON.stringify(load));
}

export function sweepTemplateContents(): void {
  if (!pending.size || !state?.host) return;
  for (const [key, entry] of pending) {
    const {load} = entry, found = contents.get(load.name);
    if (found) {
      const ready = attempt(() => isReady(world.getDimension(load.dimension), load, found));
      if (!ready.ok || !ready.value) { entry.since = undefined; continue; }
      entry.since ??= system.currentTick;
      if (system.currentTick - entry.since < settleTicks) continue;
    }
    pending.delete(key);
    save(prefix + key, undefined);
    if (found) restore(load, found);
  }
}
