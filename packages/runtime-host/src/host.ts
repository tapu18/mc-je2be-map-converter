import { spawnDisplay } from "./display.ts";
import { applyEntityInitialState, applyEquipment, initialSpawnOptions } from "./entity-initial-state.ts";
import { spawnInteraction } from "./interaction.ts";
import { spawnMarker } from "./marker.ts";
import { rewriteRuntimeNative, javaEntityType, executeCommand, RuntimeState, dimensionId, type RuntimeBlockTable, type EventCriterion, type CommandIR, type ChainOrder, type Block, type EntityRelation, type ExecutionContext, type ExecutionHost, type FunctionLine, type Position, type Rotation, type RuntimeEntity, type BlockReadMappings, type SignPlacement, type CommandResult, type ExecutionResult } from "@je2be/core/host";
import { itemCommands } from "./item-command.ts";
import { ClickForms, type FormPresenter } from "./click-forms.ts";
import { lecternPlacer } from "./lectern.ts";
import { droplessKillTarget, killEntity, killTargets } from "./kill.ts";
import { BlockPermutation, DyeColor, GameMode, SignSide, world, type Entity, type Player, type Vector3 } from "@minecraft/server";
import { FakePlayers, holderTarget, onlinePlayers, projectHolder, readScores, labeledObjective, projectDisplaySlots, readDisplaySlots } from "./holders.ts";
import { placedSignClicks } from "./sign-clicks.ts";
import { applyEntityFields, applyTransform, entityMotion, entityRotation, javaUuid, readEntityField } from "./entity-nbt.ts";
import { blockNbtStore, readBlockNbt, virtualBlockNbt } from "./block-nbt.ts";
import { entityItems } from "./item-nbt.ts";
import { javaBiomeId } from "./biome.ts";

export type HostError = { kind: "unloaded" | "out-of-bounds" | "absent" | "invalid" | "exception" | "unsupported"; message: string };
export type HostResult<T> = { ok: true; value: T } | { ok: false; error: HostError };
const ok = <T>(value: T): HostResult<T> => ({ ok: true, value });
const fail = (kind: HostError["kind"], message: string): HostResult<never> => ({ ok: false, error: { kind, message } });
function attempt<T>(fn: () => T): HostResult<T> {
  try { return ok(fn()); } catch (error) {
    const name = error instanceof Error ? error.name : "";
    const kind = name.includes("UnloadedChunk") ? "unloaded" : name.includes("OutOfWorldBoundaries") ? "out-of-bounds" : name.includes("InvalidEntity") ? "invalid" : "exception";
    return fail(kind, String(error));
  }
}
export type Property = boolean | number | string | Vector3;
export type BlockState = { type: string; states: Record<string, boolean | number | string> };

/** Candidate enumeration only covers loaded entities; consumers must not treat it as complete. */
export function candidates(dimension: string): HostResult<{ ids: string[]; complete: false }> {
  return attempt(() => ({ ids: world.getDimension(dimension).getEntities().map(entity => entity.id), complete: false as const }));
}
export function entity(id: string): HostResult<{ id: string; type: string; location: Vector3 }> {
  const result = attempt(() => {
    const found = world.getEntity(id);
    return found ? { id: found.id, type: found.typeId, location: found.location } : undefined;
  });
  return result.ok && !result.value ? fail("absent", `entity ${id} not found`) : result as HostResult<{ id: string; type: string; location: Vector3 }>;
}
export function readBlock(dimension: string, position: Vector3): HostResult<BlockState> {
  const result = attempt(() => {
    const block = world.getDimension(dimension).getBlock(position);
    return block ? { type: block.typeId, states: block.permutation.getAllStates() } : undefined;
  });
  return result.ok && !result.value ? fail("unloaded", "block is not loaded") : result as HostResult<BlockState>;
}
export function writeBlock(dimension: string, position: Vector3, state: BlockState): HostResult<void> {
  const result = attempt(() => {
    const block = world.getDimension(dimension).getBlock(position);
    if (!block) return false;
    block.setPermutation(BlockPermutation.resolve(state.type, state.states));
    return true;
  });
  return !result.ok ? result : result.value ? ok(undefined) : fail("unloaded", "block is not loaded");
}
/** A caller must explicitly identify commands whose effect can be observed synchronously. */
export function nativeCommand(dimension: string, command: string, completion: "synchronous" | "deferred"): HostResult<{ status: "known"; successCount: number } | { status: "unknown" }> {
  return runNative(() => world.getDimension(dimension), command, completion);
}
function runNative(source: () => { runCommand(command: string): {successCount: number} }, command: string, completion: "synchronous" | "deferred") {
  return attempt(() => {
    const result = source().runCommand(command);
    return completion === "synchronous" ? { status: "known" as const, successCount: result.successCount } : { status: "unknown" as const };
  });
}

export type NativeCommandResolver = (source: string) =>
  {command: string; completion: "synchronous" | "deferred"} | undefined;

/** The failure of a function line that has neither a runtime family nor a BE rewrite (#353). */
export const UNDELEGATED = "no BE command for this line";
export type SessionOptions = {
  /**
   * Fail function lines without a native delegate like a Java command that fails at run time, instead of reporting
   * `unsupported command`, which stops the function. Warns once per line. Command-block chains delegate their planned
   * commands first, and their other lines fail the same way (#747).
   */
  failUndelegated?: boolean;
  /**
   * Fail function lines that hit an unsupported core construct (unsupported execute step, entity NBT, item command…) like a
   * Java command that fails at run time, instead of stopping the function, its callers and the tick loop (#679). Warns once
   * per line. Score projection failures, unknown native results and exceeded budgets still stop the session.
   */
  continueOnUnsupported?: boolean;
  /** Rewrite concrete native terminals that need no external mapping table (#452), or only `macroBlocks` (#692). */
  rewriteNative?: boolean;
  /** Block rows for the block states macro templates name outside their holes (#692). */
  macroBlocks?: RuntimeBlockTable;
  clickForm?: FormPresenter;
  warn?: (message: string) => void;
  itemIds?: readonly (readonly [string, string])[];
  lecternIds?: readonly (readonly [string, string])[];
  blockStates?: BlockReadMappings;
};

export const bedrockDimension = (id: string) => dimensionId(id) === "minecraft:the_nether" ? "nether" : dimensionId(id).replace(/^minecraft:/, "");
const dimensions = ["overworld", "nether", "the_end"];
const gameModes: Record<GameMode, NonNullable<RuntimeEntity["gamemode"]>> = {
  [GameMode.Survival]: "survival",
  [GameMode.Creative]: "creative",
  [GameMode.Adventure]: "adventure",
  [GameMode.Spectator]: "spectator",
};

/** BE command coordinates use decimal tokens. Integer X/Z tokens can snap to block centers. */
function nativeNumber(value: number): string {
  const [coefficient, exponent] = String(value).split("e") as [string, string?];
  if (exponent === undefined) return Number.isInteger(value) ? coefficient + ".0" : coefficient;
  const [integer, fraction = ""] = coefficient.replace(/^-/, "").split(".") as [string, string?];
  const digits = integer + fraction;
  const point = integer.length + Number(exponent);
  const sign = value < 0 ? "-" : "";
  if (point <= 0) return sign + "0." + "0".repeat(-point) + digits;
  if (point >= digits.length) return sign + digits + "0".repeat(point - digits.length) + ".0";
  return sign + digits.slice(0, point) + "." + digits.slice(point);
}

/**
 * BE block writes with only absolute coordinates read nothing from the execution context but its dimension. They run
 * on that dimension without the `execute` prefix, which costs about three times as much per call in BDS (#648).
 */
const contextFreeCommand = (command: string): boolean => /^(?:setblock|fill|clone) [^@~^]*$/.test(command);

function executeNative(context: ExecutionContext, native: NonNullable<ReturnType<NativeCommandResolver>>): CommandResult {
  const dimension = bedrockDimension(context.dimension);
  const contextFree = contextFreeCommand(native.command);
  const source = () => {
    if (context.executor === undefined) return world.getDimension(dimension);
    const executor = world.getEntity(context.executor);
    if (!executor?.isValid) throw Error(`executor ${context.executor} is unavailable`);
    return contextFree ? world.getDimension(dimension) : executor;
  };
  const prefix = `execute in ${dimension} positioned ${context.position.map(nativeNumber).join(" ")} rotated ${context.rotation.map(nativeNumber).join(" ")} anchored ${context.anchor}`;
  const killTarget = droplessKillTarget(native.command);
  if (killTarget !== undefined) {
    const killed = attempt(() => killTargets(source(), prefix, killTarget));
    if (!killed.ok) return {success: false, error: killed.error.message};
    if (native.completion === "deferred") return {status: "unknown"};
    return killed.value > 0 ? {success: true, result: killed.value} : {success: false, error: "native command failed"};
  }
  const command = contextFree ? native.command : `${prefix} run ${native.command}`;
  const result = runNative(source, command, native.completion);
  if (!result.ok) return {success: false, error: result.error.message};
  if (result.value.status === "unknown") return result.value;
  return result.value.successCount > 0
    ? {success: true, result: result.value.successCount}
    : {success: false, error: "native command failed"};
}

/**
 * Java terminals that can neither read nor change scoreboard values (#648): block writes, and particles shown to the
 * default or named viewers. Their BE delegate is a translation of the same line. Delegating one needs no score
 * projection first; the next projection writes the same final values, and nothing reads BE scores between two
 * projections in the same synchronous callback.
 */
const scoreBlindTerminal = (command: NonNullable<CommandIR["command"]>): boolean => ["setblock", "fill", "clone"].includes(command.name)
  || command.name === "particle" && !command.nodes.some(node => node.value?.kind === "selector");

function relatedEntities(entity: Entity, relation: EntityRelation): readonly (Entity | undefined)[] {
  switch (relation) {
    case "passengers": return entity.getComponent("minecraft:rideable")?.getRiders() ?? [];
    case "vehicle": return [entity.getComponent("minecraft:riding")?.entityRidingOn];
    case "leasher": return [entity.getComponent("minecraft:leashable")?.leashHolder];
    case "origin": return [entity.getComponent("minecraft:projectile")?.owner];
    case "owner": return [entity.getComponent("minecraft:is_tamed")?.tamedToPlayer
      ?? entity.getComponent("minecraft:tameable")?.tamedToPlayer
      ?? entity.getComponent("minecraft:tamemount")?.tamedToPlayer];
    case "controller": {
      const rideable = entity.getComponent("minecraft:rideable");
      if (!rideable || rideable.controllingSeat !== 0) return [];
      const first = rideable.getRiders()[0];
      // Bedrock does not expose Java's mob-specific passenger control rules.
      if (entity.typeId === "minecraft:boat" || entity.typeId === "minecraft:chest_boat") {
        return first?.typeId === "minecraft:player" ? [first] : [];
      }
      return [];
    }
  }
}

function placeSign(dimension: string, position: [number, number, number], sign: SignPlacement): ExecutionResult {
  const placed = attempt(() => {
    const target = world.getDimension(bedrockDimension(dimension));
    const [x, y, z] = position;
    const at = {x, y, z};
    const block = target.getBlock(at);
    if (!block || (sign.mode === "keep" && !block.isAir)) return false;

    const sides = [[SignSide.Front, sign.front], [SignSide.Back, sign.back]] as const;
    if (sign.mode === "replace" && block.matches(sign.id, sign.states)) {
      // Java reports success for an NBT-only change. Native BE setblock reports zero for this permutation.
      const component = block.getComponent("minecraft:sign");
      if (!component) return false;
      const normalize = (value: string | undefined) => (value ?? "").replace(/\n+$/, "");
      const unchanged = component.isWaxed === sign.waxed && sides.every(([side, text]) => {
        const dye = component.getTextDyeColor(side);
        return !component.getRawText(side) && (dye === undefined || dye === DyeColor.Black)
          && normalize(component.getText(side)) === normalize(text);
      });
      if (unchanged) return false;
    } else {
      const states = Object.entries(sign.states).map(([key, value]) => `${JSON.stringify(key)}=${JSON.stringify(value)}`);
      const permutation = states.length ? ` [${states.join(",")}]` : "";
      if (target.runCommand(`setblock ${x} ${y} ${z} ${sign.id}${permutation} ${sign.mode}`).successCount === 0) return false;
    }

    const component = target.getBlock(at)?.getComponent("minecraft:sign");
    if (!component) throw Error("placed block has no sign component");
    for (const [side, text] of sides) {
      component.setText(text, side);
      if (component.getTextDyeColor(side) !== undefined) component.setTextDyeColor(undefined, side);
    }
    component.setWaxed(sign.waxed);
    placedSignClicks(dimension, position, sign.clicks);
    return true;
  });
  if (!placed.ok) return {success: false, error: placed.error.message};
  return placed.value ? {success: true, result: 1} : {success: false, error: "sign placement failed"};
}

/**
 * Each attribute is read from BE when a selector or modifier first uses it, then kept for the object (#675). Reading every
 * attribute up front cost about 13 µs per enumerated candidate and 20 µs per @s lookup (#663). The core uses an object only
 * within the selection or modifier that produced it, before any command can change the entity, so a first-use read sees
 * the same state as a read at selection. Getters live on the prototype: an object literal with a closure per attribute
 * cost about 7 µs per candidate to build and made the next runCommand slower (#675).
 */
class LazyEntity implements RuntimeEntity {
  readonly dimension: string;
  #entity: Entity;
  #location: Vector3 | undefined;
  #id: string | undefined;
  #typeId: string | undefined;
  #type: string | undefined;
  #tags: string[] | undefined;
  #position: Position | undefined;
  #rotation: Rotation | undefined;
  #eyeHeight: number | undefined;
  #boundingBox: {min: Position; max: Position} | undefined;
  #player: {name: string; gamemode: RuntimeEntity["gamemode"]} | null | undefined;

  constructor(entity: Entity, dimension: string, location?: Vector3, id?: string) {
    this.#entity = entity;
    this.dimension = dimensionId(dimension);
    this.#location = location;
    this.#id = id;
  }

  get id() { return this.#id ??= this.#entity.id; }
  get type() { return this.#type ??= javaEntityType(this.#typeId ??= this.#entity.typeId); }
  get tags() { return this.#tags ??= this.#entity.getTags(); }
  get position(): Position {
    if (!this.#position) {
      const {x, y, z} = this.#location ?? this.#entity.location;
      this.#position = [x, y, z];
    }
    return this.#position;
  }
  get rotation(): Rotation {
    if (!this.#rotation) {
      const {x: pitch, y: yaw} = entityRotation(this.#entity);
      this.#rotation = [yaw, pitch];
    }
    return this.#rotation;
  }
  get eyeHeight() { return this.#eyeHeight ??= this.#entity.getHeadLocation().y - this.position[1]; }
  get boundingBox() {
    if (!this.#boundingBox) {
      const {center, extent} = this.#entity.getAABB();
      this.#boundingBox = {
        min: [center.x - extent.x, center.y - extent.y, center.z - extent.z],
        max: [center.x + extent.x, center.y + extent.y, center.z + extent.z],
      };
    }
    return this.#boundingBox;
  }
  get name() { return this.#playerState()?.name; }
  get gamemode() { return this.#playerState()?.gamemode; }
  #playerState() {
    if (this.#player === undefined) {
      const player = (this.#typeId ??= this.#entity.typeId) === "minecraft:player" ? this.#entity as Player : undefined;
      this.#player = player ? {name: player.name, gamemode: gameModes[player.getGameMode()]} : null;
    }
    return this.#player ?? undefined;
  }
  /** Prototype getters are not own properties; serialize every attribute for diagnostics and comparisons. */
  toJSON() {
    const {id, type, tags, position, boundingBox, rotation, dimension, eyeHeight, name, gamemode} = this;
    return {id, type, tags, position, boundingBox, rotation, dimension, eyeHeight, name, gamemode};
  }
}

function runtimeEntity(entity: Entity, dimension: string, location?: Vector3, id?: string): RuntimeEntity {
  return new LazyEntity(entity, dimension, location, id);
}

function executionHost(runNative: NonNullable<ExecutionHost["runNative"]>, options: SessionOptions, chainCommands: () => ReadonlyMap<string, string> | undefined): ExecutionHost {
  const items = entityItems(options.itemIds ?? []);
  const executeItem = itemCommands(options.itemIds ?? [], id => world.getDimension(bedrockDimension(id)));
  const itemIds = new Map(options.itemIds ?? []);
  const placeLectern = lecternPlacer(new Map(options.lecternIds));
  const readCandidates = (dimension: string, [x, y, z]: Position) => {
    const result = attempt(() => {
      const block = world.getDimension(bedrockDimension(dimension)).getBlock({x, y, z});
      if (!block) return {success: false, error: "block position not loaded"} as const;
      const id = block.typeId;
      const observed = block.permutation.getAllStates();
      const waterlogged = String(block.isWaterlogged);
      // BE keeps the lectern book in the block's inventory, not in a block state (#695).
      const hasBook = id === "minecraft:lectern" ? String(!!block.getComponent("minecraft:inventory")?.container?.getItem(0)) : undefined;
      const rows = options.blockStates?.[id]?.filter(([states, , java]) =>
        (java.waterlogged === undefined || java.waterlogged === waterlogged)
        && (hasBook === undefined || java.has_book === undefined || java.has_book === hasBook)
        && Object.entries(states).every(([key, value]) => observed[key] === value));
      if (!rows?.length) return {success: false, error: `no Java block mapping for ${id} ${JSON.stringify(observed)}`} as const;
      const nbt = virtualBlockNbt(block);
      return rows.map(([, id, states]): Block => ({kind: "block", id, states, tag: false, ...(nbt && {nbt})}));
    });
    return result.ok ? result.value : {success: false as const, error: result.error.message};
  };
  return {
    placeSign,
    itemCommand: operation => {
      const result = attempt(() => executeItem(operation));
      return result.ok ? result.value : {success: false, error: result.error.message};
    },
    random: Math.random,
    entityPredicateFlag: (id, flag) => {
      const result = attempt(() => {
        const e = world.getEntity(id);
        if (!e?.isValid) return undefined;
        switch (flag) {
          case "is_on_ground": return e.isOnGround;
          case "is_on_fire": return !!e.getComponent("minecraft:onfire");
          case "is_sneaking": return e.isSneaking;
          case "is_sprinting": return e.isSprinting;
          case "is_swimming": return e.isSwimming;
          case "is_baby": return !!e.getComponent("minecraft:is_baby");
        }
      });
      return result.ok ? result.value : undefined;
    },
    matchBlock: (dimension, [x, y, z], predicate) => {
      const result = attempt(() => world.getDimension(bedrockDimension(dimension)).getBlock({x, y, z})
        ?.matches(predicate.id, predicate.states));
      return result.ok ? result.value : undefined;
    },
    summonEntity: (dimension, position, initial) => {
      const result = attempt(() => {
        // An item without an unambiguous Bedrock ID is left out; before #671 the whole equipment was dropped.
        const equipment = (initial.state.equipment ?? []).flatMap(item => {
          const type = itemIds.get(item.type);
          if (!type) console.warn("[je2be] summon equipment." + item.slot + ": no unambiguous Bedrock item mapping for " + item.type);
          return type ? [{...item, type}] : [];
        });
        const target = world.getDimension(bedrockDimension(dimension));
        const before = new Set(target.getEntities().map(entity => entity.id));
        const [yaw, pitch] = initial.rotation;
        let entity: Entity;
        if (initial.state.persistent !== undefined) {
          entity = target.spawnEntity(`minecraft:${initial.type}`, {x: position[0], y: position[1], z: position[2]}, {initialRotation: yaw, ...initialSpawnOptions(initial.state)});
        } else {
          if (!target.runCommand(`summon ${initial.type} ${position.join(" ")} ${yaw} ${pitch}`).successCount) throw Error("summon failed");
          const created = target.getEntities().filter(entity => !before.has(entity.id)
            && javaEntityType(entity.typeId) === javaEntityType(`minecraft:${initial.type}`));
          if (created.length !== 1) throw Error("summon did not create exactly one identifiable entity");
          entity = created[0]!;
        }
        applyEntityInitialState(entity, initial.state);
        applyEquipment(entity, equipment);
        for (const tag of initial.tags) entity.addTag(tag);
        applyTransform(entity, {rotation: initial.rotation});
      });
      return result.ok ? {success: true, result: 1} : {success: false, error: result.error.message};
    },
    summonDisplay: (dimension, [x,y,z], type, initial, textFormat) => {
      const result = attempt(() => spawnDisplay(bedrockDimension(dimension), {x,y,z}, type, initial, textFormat));
      if (!result.ok) console.warn("[je2be] display summon failed: " + result.error.message);
      return result.ok ? {success:true, result:1} : {success:false,error:result.error.message};
    },
    summonInteraction: (dimension, [x, y, z], initial) => {
      const result = attempt(() => spawnInteraction(bedrockDimension(dimension), {x, y, z}, initial));
      return result.ok ? {success: true, result: 1} : {success: false, error: result.error.message};
    },
    summonMarker: (dimension, [x, y, z], initial) => {
      const result = attempt(() => spawnMarker(bedrockDimension(dimension), {x, y, z}, initial));
      return result.ok ? {success: true, result: 1} : {success: false, error: result.error.message};
    },
    killEntity: id => {
      const result = attempt(() => {
        const entity = world.getEntity(id);
        if (!entity?.isValid) throw Error(`entity ${id} is unavailable`);
        return killEntity(entity);
      });
      if (!result.ok) return {success: false, error: result.error.message};
      return result.value ? {success: true, result: 1} : {success: false, error: "Bedrock did not kill the entity"};
    },
    entities: () => dimensions.flatMap(dimension => world.getDimension(dimension).getEntities()
      .map(entity => runtimeEntity(entity, dimension))),
    entityById: id => {
      const result = attempt(() => {
        const entity = world.getEntity(id);
        if (!entity?.isValid) return undefined;
        const dimension = entity.dimension;
        const location = entity.location;
        if (!dimensions.includes(bedrockDimension(dimension.id))) return undefined;
        if (!dimension.isChunkLoaded(location)) {
          // An entity can still be enumerated while its chunk is unloading.
          const loaded = dimension.getEntities().find(candidate => candidate.id === id);
          return loaded && runtimeEntity(loaded, dimension.id, undefined, id);
        }
        return runtimeEntity(entity, dimension.id, location, id);
      });
      return result.ok ? result.value : undefined;
    },
    relatedEntities: (id, relation) => {
      const result = attempt(() => {
        const entity = world.getEntity(id);
        return entity?.isValid ? relatedEntities(entity, relation).flatMap(target => target?.isValid ? [target.id] : []) : [];
      });
      return result.ok ? result.value : [];
    },
    entityMotion: id => {
      const result = attempt(() => { const entity = world.getEntity(id); return entity && entityMotion(entity); });
      return result.ok ? result.value : undefined;
    },
    entityUuid: id => {
      const result = attempt(() => { const entity = world.getEntity(id); return entity && javaUuid(entity); });
      return result.ok ? result.value : undefined;
    },
    readEntityField: (id, key) => {
      const result = attempt(() => {
        const entity = world.getEntity(id);
        return entity?.isValid ? readEntityField(entity, key) : undefined;
      });
      return result.ok ? result.value : undefined;
    },
    writeEntityFields: (id, fields) => {
      const result = attempt(() => {
        const entity = world.getEntity(id);
        if (!entity?.isValid) throw Error("entity is unavailable");
        applyEntityFields(entity, fields);
      });
      return result.ok ? {success: true, result: 1} : {success: false, error: result.error.message};
    },
    writeEntityTransform: (id, transform) => {
      const result = attempt(() => {
        const entity = world.getEntity(id);
        if (!entity?.isValid) throw Error("entity is unavailable");
        applyTransform(entity, transform);
      });
      return result.ok ? {success: true, result: 1} : {success: false, error: result.error.message};
    },
    readEntityItemNbt: (id, path) => {
      const result = attempt(() => {
        const entity = world.getEntity(id);
        if (!entity?.isValid) throw Error("entity is unavailable");
        return items.read(entity, path);
      });
      return result.ok ? {ok: true, values: result.value} : {ok: false, error: result.error.message};
    },
    writeEntityItemNbt: (id, path, value, merge) => {
      const result = attempt(() => {
        const entity = world.getEntity(id);
        if (!entity?.isValid) throw Error("entity is unavailable");
        return items.write(entity, path, value, merge);
      });
      return result.ok ? result.value : {success: false, error: result.error.message};
    },
    readBlockNbt: (dimension, position) => {
      const result = attempt(() => readBlockNbt(bedrockDimension(dimension), position));
      return result.ok ? result.value : undefined;
    },
    blockNbtStore: (dimension, position, path) => {
      const result = attempt(() => blockNbtStore(bedrockDimension(dimension), position, path));
      if (!result.ok) return {success: false, error: result.error.message};
      const store = result.value;
      if (typeof store !== "function") return store;
      return value => {
        const written = attempt(() => store(value));
        return written.ok ? written.value : {success: false, error: written.error.message};
      };
    },
    isBlockLoaded: (dimension, [x, y, z]) => {
      const result = attempt(() => world.getDimension(bedrockDimension(dimension)).getBlock({x, y, z}));
      return result.ok && result.value !== undefined;
    },
    isLoaded: (dimension, [x, , z]) => {
      const result = attempt(() => {
        const target = world.getDimension(bedrockDimension(dimension));
        // Java checks the chunk column even when the condition's Y is outside the build range.
        return target.isChunkLoaded({x, y: target.heightRange.min, z});
      });
      return result.ok && result.value;
    },
    readBiome: (dimension, [x, y, z]) => {
      const result = attempt(() => javaBiomeId(world.getDimension(bedrockDimension(dimension)).getBiome({x, y, z}).id));
      return result.ok ? result.value : undefined;
    },
    get nativeBlockConditions() { return chainCommands() !== undefined; },
    hasNativeBlockCondition: source => chainCommands()?.has(source) ?? false,
    readBlockCandidates: readCandidates,
    readBlock: (dimension, position) => {
      const candidates = readCandidates(dimension, position);
      return Array.isArray(candidates) && candidates.length === 1 ? candidates[0] : undefined;
    },
    placeLectern: (dimension, position, book, keep) => placeLectern(bedrockDimension(dimension), position, book, keep),
    runNative,
    // Script console output reaches the content log, where Java's macro errors would appear in the server log.
    diagnostic: message => console.warn(`[je2be] ${message}`),
  };
}
export function readProperty(key: string): HostResult<Property | undefined> { return attempt(() => world.getDynamicProperty(key)); }
export function writeProperty(key: string, value?: Property): HostResult<void> { return attempt(() => world.setDynamicProperty(key, value)); }

type Scores = Map<string, Map<string, number>> & {displayNames: Map<string, string>; displaySlots: Map<string, string>};
const snapshot = (state: RuntimeState): Scores => Object.assign(new Map([...state.scores.objectives].map(([id, scores]) => [id, new Map(scores)])), {
  displayNames: new Map(state.scores.displayNames), displaySlots: new Map(state.scores.displaySlots),
});
const ordered = (values: Iterable<string>): string[] => [...values].sort();
type Projection = { ok: true } | { ok: false; target: string; error: HostError };

/** Gather each input's chains at its first launch and sort them by rank; keep the launch order otherwise (#722). */
export function orderQueuedChains(queue: readonly { run: () => void; order?: ChainOrder }[]): (() => void)[] {
  const byInput = new Map<string, { run: () => void; rank: number }[]>();
  for (const {run, order} of queue) if (order) {
    const members = byInput.get(order.input);
    if (members) members.push({run, rank: order.rank});
    else byInput.set(order.input, [{run, rank: order.rank}]);
  }
  const out: (() => void)[] = [];
  for (const {run, order} of queue) {
    if (!order) out.push(run);
    else {
      const members = byInput.get(order.input);
      if (!members) continue;
      byInput.delete(order.input);
      out.push(...members.sort((a, b) => a.rank - b.rank).map(member => member.run));
    }
  }
  return out;
}

function project(before: Scores, after: Scores, deferred: Set<string>): Projection {
  const perform = (target: string, action: () => void): Projection => {
    const result = attempt(action);
    return result.ok ? { ok: true } : { ok: false, target, error: result.error };
  };
  let players: Map<string, Player> | undefined;
  for (const id of ordered(before.keys())) if (!after.has(id)) {
    const result = perform(id, () => { if (!world.scoreboard.removeObjective(id)) throw Error("objective missing"); });
    if (!result.ok) return result;
    for (const key of deferred) if (key.startsWith(id + "\0")) deferred.delete(key);
  }
  for (const id of ordered(after.keys())) {
    const scores = after.get(id)!;
    const label = after.displayNames.get(id) ?? id;
    const recreate = !before.has(id) || before.displayNames.get(id) !== label;
    if (recreate) {
      const result = perform(id, () => {
        // A new core objective must not adopt an unmanaged native objective with the same ID.
        if (!before.has(id) && world.scoreboard.getObjective(id)) throw Error("objective already exists");
        labeledObjective(id, label);
      });
      if (!result.ok) return result;
    }
    const previous = before.get(id) ?? new Map<string, number>();
    const changed = [...previous.keys()].filter(holder => !scores.has(holder));
    for (const holder of scores.keys()) if (recreate || previous.get(holder) !== scores.get(holder)) changed.push(holder);
    let fakes: FakePlayers | undefined;
    for (const holder of ordered(changed)) {
      const result = perform(`${id}/${holder}`, () => {
        const objective = world.scoreboard.getObjective(id);
        if (!objective) throw Error("objective missing");
        players ??= onlinePlayers();
        fakes ??= new FakePlayers(objective);
        if (projectHolder(objective, holder, scores.get(holder), players, fakes)) deferred.delete(`${id}\0${holder}`);
        else deferred.add(`${id}\0${holder}`);
      });
      if (!result.ok) return result;
    }
  }
  return perform("display slots", () => projectDisplaySlots(after.displaySlots, before.displaySlots));
}

/** One instance tracks whether a failed projection makes subsequent execution unsafe. */
export class RuntimeSession {
  readonly state: RuntimeState;
  private consistent = true;
  private unknownNative = false;
  private restricted = false;
  private pendingScores: Scores | undefined;
  /** `objective\0holder` keys whose BE target (an unloaded entity) was unavailable. */
  private readonly deferred = new Set<string>();
  /** Player names online at the last writable sync; undefined before the first one. */
  private online: Set<string> | undefined;
  private chainCommands: ReadonlyMap<string, string> | undefined;
  private pendingNative: { before: Scores; run: () => CommandResult; source: string }[] = [];
  /** Chains moved to the writable phase (#93 decision 2), in launch order. */
  private queuedChains: { run: () => void; order?: ChainOrder }[] = [];
  /** Lines already warned about as undelegated: `function:line`, or the source outside functions. */
  readonly undelegatedLines = new Set<string>();
  /** Function lines (`function:line`) already warned about as unsupported (#679). */
  readonly unsupportedLines = new Set<string>();
  constructor(state = new RuntimeState(), resolveNative?: NativeCommandResolver, options: SessionOptions = {}) {
    this.state = state;
    const warn = options.warn ?? (message => console.warn(message));
    state.host ??= executionHost((terminal, context, source, origin) => {
      // A command-block chain delegates what the converter planned. In the launcher callback, other global delegates
      // would leave an unknown result the converter has not accounted for, so only a runtime rewrite runs, in order
      // with the chain's own deferred commands (#747).
      const chainRestricted = this.chainCommands !== undefined && this.restricted;
      if (this.chainCommands) {
        const command = this.chainCommands.get(source);
        if (command !== undefined) return this.restricted
          ? this.deferChainCommand(source, command, context)
          : executeNative(context, {command, completion: "synchronous"});
      }
      const native = chainRestricted ? undefined : resolveNative?.(source);
      if (native) return this.restricted ? {status: "unknown"} : executeNative(context, native);
      // Data pack lines reached from a chain fail or delegate like those of data pack execution (#353, #452, #747).
      if (options.rewriteNative) {
        const rewritten = rewriteRuntimeNative(terminal, source, options.macroBlocks);
        if (rewritten.status === "rewritten" || rewritten.status === "unchanged") {
          if (chainRestricted) return this.deferChainCommand(source, rewritten.command, context);
          return this.restricted ? {status: "unknown"} : executeNative(context, {command: rewritten.command, completion: "synchronous"});
        }
        const reason = rewritten.status === "invalid" ? rewritten.message : rewritten.issues.map(issue => issue.message).join("; ");
        return this.undelegated(source, origin, warn, reason);
      }
      if (options.failUndelegated) return this.undelegated(source, origin, warn);
    }, options, () => this.chainCommands);
    if (options.continueOnUnsupported) state.host.unsupportedLine = (error, source, origin) => {
      const key = `${origin.function}:${origin.line}`;
      if (this.unsupportedLines.has(key)) return;
      this.unsupportedLines.add(key);
      warn(`[je2be] function ${origin.function} command ${origin.line} fails as unsupported: ${source} (${error})`);
    };
    const forms = new ClickForms(this, options.clickForm);
    state.host.showClickText = (ir, context) => {
      if (this.restricted) {
        this.queueChain(() => { this.execute(ir, context); });
        return {success: true, result: 1};
      }
      return forms.display(ir, context);
    };
  }
  get isConsistent(): boolean { return this.consistent; }
  /**
   * Project pending changes, then capture changes made by native commands to managed scores.
   * `writable` is false inside a custom command, where deferred entity projections cannot be retried.
   */
  syncScores(writable = true): void {
    if (!this.consistent) throw Error("inconsistent session");
    try {
      if (this.pendingScores) {
        let before = this.pendingScores;
        const flush = (after: Scores) => {
          const projection = project(before, after, this.deferred);
          if (!projection.ok) throw Error(`score projection failed for ${projection.target}: ${projection.error.message}`);
          before = after;
        };
        for (const pending of this.pendingNative) {
          flush(pending.before);
          const result = pending.run();
          if (!("status" in result) && !result.success) console.warn(`[je2be] deferred ${pending.source}: ${result.error}`);
        }
        this.pendingNative = [];
        flush(snapshot(this.state));
        this.pendingScores = undefined;
      }
      readDisplaySlots(this.state);
      const players = onlinePlayers();
      // A player who joined or left changes the holder's BE target: an offline player's own
      // identity cannot be found by name, and a rejoining player's identity holds a stale value.
      const first = this.online === undefined;
      const unsettled = new Set([...players.keys()].filter(name => first || !this.online!.has(name)));
      for (const name of this.online ?? []) if (!players.has(name)) unsettled.add(name);
      if (writable) {
        for (const [id, scores] of this.state.scores.objectives) {
          const objective = world.scoreboard.getObjective(id);
          if (!objective) throw Error(`managed objective missing: ${id}`);
          const fakes = new FakePlayers(objective);
          for (const name of unsettled) projectHolder(objective, name, scores.get(name), players, fakes);
          // BE may still hold an older value for an entity that was unloaded at startup.
          if (first) for (const holder of scores.keys()) if (holderTarget(holder, players).kind === "unavailable") this.deferred.add(`${id}\0${holder}`);
        }
        unsettled.clear();
        this.online = new Set(players.keys());
      }
      if (writable) for (const key of [...this.deferred]) {
        const [id, holder] = key.split("\0") as [string, string];
        const objective = world.scoreboard.getObjective(id);
        if (!objective) throw Error(`managed objective missing: ${id}`);
        if (projectHolder(objective, holder, this.state.scores.get(holder, id), players)) this.deferred.delete(key);
      }
      for (const [id, scores] of this.state.scores.objectives) {
        const objective = world.scoreboard.getObjective(id);
        if (!objective) throw Error(`managed objective missing: ${id}`);
        readScores(objective, scores, players, this.deferred, unsettled);
      }
    } catch (error) { this.consistent = false; throw error; }
  }
  halt(): void { this.consistent = false; }

  private undelegated(source: string, origin: FunctionLine | undefined, warn: (message: string) => void, reason?: string): CommandResult {
    const key = origin ? `${origin.function}:${origin.line}` : source;
    if (!this.undelegatedLines.has(key)) {
      this.undelegatedLines.add(key);
      warn(`[je2be] ${origin ? `function ${origin.function} command ${origin.line}` : "command"} fails without a BE command: ${source}${reason ? ` (${reason})` : ""}`);
    }
    return {success: false, error: reason ? `${UNDELEGATED}: ${reason}` : UNDELEGATED};
  }

  deferChainCommand(source: string, command: string, context: ExecutionContext): CommandResult {
    if (!this.consistent) return {success: false, error: "inconsistent session"};
    if (this.unknownNative) return {status: "unknown"};
    this.beginRestricted();
    this.pendingNative.push({before: snapshot(this.state), source, run: () => executeNative(context, {command, completion: "synchronous"})});
    return {status: "unknown"};
  }

  /**
   * Queue a whole chain for the writable phase after this tick's command blocks (#93 decision 2).
   * Its delegated commands then report BE's `successCount` to later conditional blocks.
   */
  queueChain(run: () => void, order?: ChainOrder): {success: false; error: string} | {status: "unknown"} | undefined {
    if (!this.consistent) return {success: false, error: "inconsistent session"};
    if (this.unknownNative) return {status: "unknown"};
    this.queuedChains.push({run, ...(order ? {order} : {})});
  }
  /**
   * Run queued chains in launch order. Call after `syncScores` in a writable tick.
   * Chains of one input component run together at the first one's place, in Java's rank (#722).
   */
  runQueuedChains(): void {
    const chains = orderQueuedChains(this.queuedChains);
    this.queuedChains = [];
    for (const run of chains) {
      if (!this.consistent) throw Error("inconsistent session");
      run();
    }
  }
  /** Run a delegated chain block synchronously after projecting pending scores. Writable phase only. */
  executeNativeNow(command: string, context: ExecutionContext): CommandResult {
    if (!this.consistent) return {success: false, error: "inconsistent session"};
    if (this.unknownNative) return {status: "unknown"};
    try { this.syncScores(); } catch (error) { return {success: false, error: String(error)}; }
    return executeNative(context, {command, completion: "synchronous"});
  }

  private beginRestricted(): void {
    // Between callbacks in one tick, core commands read the unprojected scores.
    if (this.pendingScores) return;
    this.syncScores(false);
    this.pendingScores = snapshot(this.state);
  }

  /** Apply a game event through the same deferred projection used by restricted commands. */
  recordScoreEvent(holder: string, criteria: readonly EventCriterion[]): void {
    if (!this.consistent) return;
    for (const [objective, criterion] of this.state.scores.eventCriteria) {
      if (!criteria.includes(criterion)) continue;
      this.beginRestricted();
      this.state.scores.change(holder, objective, 1);
    }
  }

  /** Count one tick of play and sneaking while the player is present. */
  recordScoreTick(): void {
    if (!this.consistent) return;
    let players: Player[] | undefined;
    for (const [objective, criterion] of this.state.scores.eventCriteria) {
      if (criterion !== "minecraft.custom:minecraft.play_time" && criterion !== "minecraft.custom:minecraft.sneak_time") continue;
      players ??= world.getPlayers();
      for (const player of players) {
        if (criterion === "minecraft.custom:minecraft.sneak_time" && !player.isSneaking) continue;
        this.beginRestricted();
        this.state.scores.change(player.name, objective, 1);
      }
    }
  }

  /** Evaluate during a custom command, leaving score projection for the next writable tick. */
  executeRestricted(ir: CommandIR, context: ExecutionContext, chainCommands?: ReadonlyMap<string, string>): CommandResult {
    if (!this.consistent) return {success: false, error: "inconsistent session"};
    if (this.unknownNative) return {status: "unknown"};
    this.beginRestricted();
    this.restricted = true;
    this.chainCommands = chainCommands;
    try { return executeCommand(this.state, ir, undefined, context, undefined, chainCommands !== undefined); }
    finally { this.restricted = false; this.chainCommands = undefined; }
  }
  runNative(dimension: string, command: string, completion: "synchronous" | "deferred") {
    if (!this.consistent) return { status: "inconsistent" as const };
    if (this.unknownNative) return { status: "unknown-native" as const };
    const result = nativeCommand(dimension, command, completion);
    if (result.ok && result.value.status === "unknown") this.unknownNative = true;
    return { status: "executed" as const, result };
  }
  /** `chainCommands` delegates command-block terminals synchronously, as in a queued chain. */
  execute(ir: CommandIR, context?: ExecutionContext, chainCommands?: ReadonlyMap<string, string>) {
    if (!this.consistent) return { status: "inconsistent" as const };
    if (this.unknownNative) return { status: "unknown-native" as const };
    try { this.syncScores(); } catch (error) { return { status: "inconsistent" as const, error: String(error) }; }
    this.chainCommands = chainCommands;
    try { return this.executeWritable(ir, context); }
    finally { this.chainCommands = undefined; }
  }
  private executeWritable(ir: CommandIR, context?: ExecutionContext) {
    let before = snapshot(this.state);
    let projection: Projection = {ok: true};
    const flush = () => {
      if (!projection.ok) return projection;
      const after = snapshot(this.state);
      projection = project(before, after, this.deferred);
      if (projection.ok) before = after;
      else this.consistent = false;
      return projection;
    };
    const core = executeCommand(this.state, ir, undefined, context, request =>
      request.kind === "native" && scoreBlindTerminal(request.command) || flush().ok ? undefined
        : {success: false, error: "score projection failed before native command"});
    projection = flush();
    if ("status" in core) this.unknownNative = true;
    return { status: "executed" as const, core, projection };
  }
}
