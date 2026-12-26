import { BLOCK_LIMIT_RULE, bedrockEffect, blockReadLookup, OTHER_JAVA_BLOCK, javaEntityType, mannequinPoseProperty, mannequinType, naturalBabyState, pistonCandidates, sharesId, startsAsBaby, vineCandidates, vineGrowth, type Block, type ExecutionHost, type NbtCompound, type Position, type RuntimeState, type SummonInitial } from "@je2be/core/host";
import { blockLimit, changeBlockLimit } from "./block-limit.ts";
import { world, type Entity, type Player } from "@minecraft/server";
import { ownBoost, readAttributes, writeAttribute } from "./attributes.ts";
import { blockNbt, blockNbtStore } from "./block-nbt.ts";
import type { BlockReads } from "./block-reads.ts";
import { javaBiomeId } from "./biome.ts";
import { damageEntity } from "./damage.ts";
import { readExperience, writeExperience } from "./experience.ts";
import { dimensionOf } from "./dimension.ts";
import { readDisplay, spawnDisplay } from "./display.ts";
import { readFallingBlock } from "./falling-blocks.ts";
import { withRememberedFacing } from "./remembered-blocks.ts";
import { blockWriteRun, writingBlock } from "./written-blocks.ts";
import { forgetSavedLoot } from "./saved-loot.ts";
import { applyEntityInitialState, applyEquipment, applyMannequinMainhand, initialSpawnOptions } from "./entity-initial-state.ts";
import { applyEntityFields, applyTransform, entityMotion, hasVirtualInvisibility, readEntityField } from "./entity-nbt.ts";
import { settleFrame } from "./frames.ts";
import { settlePainting } from "./paintings.ts";
import { currentEntity, currentId } from "./replaced-entities.ts";
import type { EntityRoster } from "./entity-roster.ts";
import { isDying } from "./entity-state.ts";
import { ensureJavaUuid } from "./java-uuid.ts";
import { isBaby, removeRiders, spawnAged } from "./mob-age.ts";
import { withoutLlamas } from "./trader-llamas.ts";
import { attempt } from "./host-result.ts";
import { spawnInteraction } from "./interaction.ts";
import { itemCommands } from "./item-command.ts";
import { entityItems } from "./item-nbt.ts";
import { killEntity } from "./kill.ts";
import { lecternPlacer } from "./lectern.ts";
import { spawnMarker } from "./marker.ts";
import { groundTeleported, onGround } from "./on-ground.ts";
import { mountDisplay } from "./passengers.ts";
import { bedrockDimension, nativeNumber } from "./native.ts";
import { probeHooks } from "./probe-hooks.ts";
import { dimensions, relatedEntities, runtimeEntity } from "./runtime-entity.ts";
import type { SessionOptions } from "./session.ts";
import { spawnSpecial } from "./special-summon.ts";
import { placeSign } from "./sign-placement.ts";
import { spectate } from "./spectators.ts";
import { lookedAtEntity } from "./view.ts";

// コアの ExecutionHost を Script API で組み立てる（#634 で host.ts から分割）。

/** Bedrock replaces what spawnEntity makes of the old IDs a tick later, without its tags and properties (#1029). */
const scriptTypes = new Map([["minecraft:villager", "minecraft:villager_v2"], ["minecraft:zombie_villager", "minecraft:zombie_villager_v2"]]);

export function executionHost(runNative: NonNullable<ExecutionHost["runNative"]>, options: SessionOptions, chainCommands: () => ReadonlyMap<string, string> | undefined, scores: RuntimeState["scores"], reads: BlockReads, roster: EntityRoster): ExecutionHost {
  const itemIds = new Map(options.itemIds ?? []);
  const items = entityItems(itemIds, scores);
  const containers = blockNbt(itemIds);
  const executeItem = itemCommands(itemIds, id => dimensionOf(bedrockDimension(id)), scores);
  const placeLectern = lecternPlacer(new Map(options.lecternIds));
  // Rows per Bedrock ID with their states as arrays. BDS runs scripts in an interpreter, where
  // destructuring and Object.entries on every row cost about as much as the block read itself (#676).
  type ReadRow = {keys: string[]; values: (string | number | boolean)[]; id: string; states: Record<string, string>; waterlogged: string | undefined; hasBook: string | undefined};
  type ReadRows = {rows: ReadRow[]; waterlogged: boolean; book: boolean; piston: boolean};
  const readRows = new Map<string, ReadRows | null>();
  // The converter writes only the rows that the conditions can read (#1069), decoded here on first use.
  const table = blockReadLookup(options.blockStates);
  const rowsFor = (id: string): ReadRows | null => {
    let entry = readRows.get(id);
    if (entry === undefined) {
      const rows = table.rows(id);
      entry = rows ? {
        rows: rows.map(([bedrock, javaId, states]) => ({keys: Object.keys(bedrock), values: Object.values(bedrock), id: javaId, states, waterlogged: states.waterlogged, hasBook: states.has_book})),
        waterlogged: rows.some(row => row[2].waterlogged !== undefined),
        // BE keeps the lectern book in the block's inventory, not in a block state (#695).
        book: id === "minecraft:lectern",
        piston: rows.some(row => row[2].extended !== undefined),
      } : null;
      readRows.set(id, entry);
    }
    return entry ?? null;
  };
  const readCandidates = (dimension: string, position: Position) => reads.readStates(dimension, position, () => candidatesAt(dimension, position));
  const candidatesAt = (dimension: string, position: Position): readonly Block[] | {success: false; error: string} => {
    try {
      const block = dimensionOf(bedrockDimension(dimension)).getBlock({x: position[0], y: position[1], z: position[2]});
      if (!block) return {success: false, error: "block position not loaded"};
      const id = block.typeId;
      const observed = block.permutation.getAllStates();
      const entry = rowsFor(id);
      const candidates: Block[] = [];
      if (entry) {
        const waterlogged = entry.waterlogged ? String(block.isWaterlogged) : undefined;
        // A Bedrock bell keeps only how often a signal came, not whether it has one (#1569).
        const powered = id === "minecraft:bell" ? String((block.getRedstonePower() ?? 0) > 0) : undefined;
        const hasBook = entry.book ? String(!!block.getComponent("minecraft:inventory")?.container?.getItem(0)) : undefined;
        // Most callers compare only the state, so the block entity is read on demand.
        let nbt: NbtCompound | undefined | null = null;
        const virtual = () => {
          const read = attempt(() => containers.virtual(block));
          return read.ok ? read.value : undefined;
        };
        const readNbt = () => {
          if (nbt === null) {
            nbt = virtual();
          } else probeHooks.reuse?.hit("block nbt", `${dimension} ${position.join(" ")}`, nbt, virtual);
          return nbt;
        };
        for (const row of entry.rows) {
          if (waterlogged !== undefined && row.waterlogged !== undefined && row.waterlogged !== waterlogged) continue;
          if (hasBook !== undefined && row.hasBook !== undefined && row.hasBook !== hasBook) continue;
          if (powered !== undefined && row.states.powered !== powered) continue;
          let same = true;
          for (let i = 0; i < row.keys.length; i++) if (observed[row.keys[i]!] !== row.values[i]) { same = false; break; }
          if (!same) continue;
          candidates.push({kind: "block", id: row.id, states: row.states, tag: false, get nbt() { return readNbt(); }} as Block);
        }
      } else if (table.partial) {
        // Left out of the table because it is none of the blocks that the conditions name.
        candidates.push({kind: "block", id: OTHER_JAVA_BLOCK, states: {}, tag: false, get nbt() {
          const read = attempt(() => containers.virtual(block));
          return read.ok ? read.value : undefined;
        }} as Block);
      }
      if (!candidates.length) return {success: false, error: `no Java block mapping for ${id} ${JSON.stringify(observed)}`};
      const vine = vineGrowth(id);
      if (vine) return vineCandidates(candidates, vine.ids.includes(block.offset({x: 0, y: vine.dy, z: 0})?.typeId ?? ""));
      if (entry?.piston) return pistonCandidates(candidates, block.getComponent("minecraft:piston")?.state);
      return withRememberedFacing(dimension, position, id, candidates);
    } catch (error) {
      return {success: false, error: String(error)};
    }
  };
  // The runtime recognizes unsupported constructs by the start of the message (#679).
  const thrown = (message: string) => ({success: false as const, error: message.replace(/^Error: (?=unsupported)/, "")});
  const spawnMob = (dimension: string, position: Position, initial: SummonInitial): Entity | undefined => {
    // Use the same reversible type IDs as item commands and entity NBT.
    const equipment = (initial.state.equipment ?? []).flatMap(item => {
      const type = itemIds.get(item.type) ?? (initial.type === mannequinType && itemIds.size === 0 ? item.type : undefined);
      if (!type) console.warn("[je2be] summon equipment." + item.slot + ": no unambiguous Bedrock item mapping for " + item.type);
      return type ? [{...item, type}] : [];
    });
    const target = dimensionOf(bedrockDimension(dimension));
    const [yaw, pitch] = initial.rotation;
    // A converted Java-only type such as `je2be:mannequin` already carries its namespace.
    const spawnType = initial.type.includes(":") ? initial.type : `minecraft:${initial.type}`;
    const type = javaEntityType(spawnType);
    const natural = initial.natural && naturalBabyState(type, Math.random);
    const state = {...initial.state, ...natural};
    const special = initial.special && spawnSpecial(target, position, initial.type, initial.special, initial.tags, itemIds);
    if (initial.special && !special) return;
    const entity = special ?? spawnAged(type, spawnEvent => {
      if (state.persistent !== undefined) {
        return target.spawnEntity(scriptTypes.get(type) ?? spawnType, {x: position[0], y: position[1], z: position[2]}, {initialRotation: yaw, ...initialSpawnOptions(state), ...(spawnEvent && {spawnEvent})});
      }
      const before = new Set(target.getEntities().map(entity => entity.id));
      if (!target.runCommand(`summon ${initial.type} ${position.map(nativeNumber).join(" ")} ${nativeNumber(yaw)} ${nativeNumber(pitch)}${spawnEvent ? ` ${spawnEvent}` : ""}`).successCount) throw Error("summon failed");
      // A strider can come with a rider of its own type.
      const created = target.getEntities().filter(entity => !before.has(entity.id) && javaEntityType(entity.typeId) === type
        && !entity.getComponent("minecraft:riding"));
      if (created.length !== 1) throw Error("summon did not create exactly one identifiable entity");
      return created[0]!;
    }, initial.natural && !natural ? undefined : startsAsBaby(state));
    if (!initial.natural) removeRiders(entity);
    withoutLlamas(entity);
    try {
      applyEntityInitialState(entity, state);
      applyEquipment(entity, equipment);
      for (const tag of initial.tags) entity.addTag(tag);
      // Java takes the yaw of a painting or a frame from its wall, and a flying projectile turns by itself.
      if (!["painting", "frame", "projectile"].includes(initial.special?.kind ?? "")) applyTransform(entity, {rotation: initial.rotation});
    } catch (error) {
      // A half-initialized mannequin would be matched by later selectors; a retry creates it again (#1053).
      if (entity.typeId === mannequinType) entity.remove();
      throw error;
    }
    return entity;
  };
  return {
    placeSign: (dimension, position, sign) => writingBlock(bedrockDimension(dimension), position, sign.mode, () => placeSign(dimension, position, sign)),
    itemCommand: operation => {
      const result = attempt(() => executeItem(operation));
      if (operation.kind === "lootFill" && result.ok && result.value.success) {
        const [x, y, z] = operation.position;
        forgetSavedLoot(operation.dimension, {x, y, z});
      }
      return result.ok ? result.value : {success: false, error: result.error.message};
    },
    random: Math.random,
    shuffle: entities => {
      for (let i = entities.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [entities[i], entities[j]] = [entities[j]!, entities[i]!];
      }
    },
    broadcast: message => { world.sendMessage(message); },
    worldSpawn: () => {
      const {x, y, z} = world.getDefaultSpawnLocation();
      return [x, y, z];
    },
    entityPredicateFlag: (id, flag) => {
      const result = attempt(() => {
        const e = currentEntity(id);
        if (!e?.isValid) return undefined;
        switch (flag) {
          case "is_on_ground": return onGround(e);
          case "is_on_fire": return !!e.getComponent("minecraft:onfire");
          case "is_sneaking": return e.isSneaking;
          case "is_sprinting": return e.isSprinting;
          case "is_swimming": return e.isSwimming;
          case "is_baby": return isBaby(e);
        }
      });
      return result.ok ? result.value : undefined;
    },
    readEntityEffect: (id, effect) => {
      const result = attempt(() => {
        const entity = currentEntity(id), type = bedrockEffect(effect);
        if (!entity?.isValid || !type) return undefined;
        // An armor stand's Java `Invisible` flag is drawn with this effect; Java has no effect then.
        if (type === "invisibility" && hasVirtualInvisibility(entity)) return {};
        // The boost that carries a changed `max_health` is no effect in Java either (#961).
        if (type === "health_boost" && ownBoost(entity)) return {};
        const active = entity.getEffect(type);
        return active ? {effect: {amplifier: active.amplifier, duration: active.duration}} : {};
      });
      return result.ok ? result.value : undefined;
    },
    readEntityEquipment: (id, slot, candidates) => {
      const result = attempt(() => {
        const entity = currentEntity(id);
        if (!entity?.isValid) throw Error("entity is unavailable");
        return items.equipped(entity, slot, candidates);
      });
      return result.ok ? result.value : {error: result.error.message};
    },
    readEntitySlot: (id, slot) => {
      const result = attempt(() => {
        const entity = currentEntity(id);
        if (!entity?.isValid) throw Error("entity is unavailable");
        return items.slotItem(entity, slot);
      });
      return result.ok ? result.value : {error: result.error.message};
    },
    lookedAtEntity: id => {
      const result = attempt(() => {
        const player = currentEntity(id);
        if (!player?.isValid || player.typeId !== "minecraft:player") throw Error("player is unavailable");
        const entity = lookedAtEntity(player as Player);
        return entity ? {entity: entity.id} : {};
      });
      return result.ok ? result.value : {error: result.error.message};
    },
    readFluid: (dimension, [x, y, z]) => {
      const result = attempt(() => {
        const block = dimensionOf(bedrockDimension(dimension)).getBlock({x, y, z});
        if (!block) return undefined;
        const kind = /^minecraft:(?:flowing_)?(water|lava)$/.exec(block.typeId)?.[1];
        // Bedrock's flowing_water is a block that is still spreading; the depth tells a source.
        if (kind) return `minecraft:${block.permutation.getState("liquid_depth") === 0 ? "" : "flowing_"}${kind}`;
        return block.isWaterlogged || block.typeId === "minecraft:bubble_column" ? "minecraft:water" : "minecraft:empty";
      });
      return result.ok ? result.value : undefined;
    },
    matchBlock: (dimension, [x, y, z], predicate) => {
      const result = attempt(() => {
        const block = dimensionOf(bedrockDimension(dimension)).getBlock({x, y, z});
        // Bedrock takes granite for stone (#1500).
        if (block && sharesId(predicate.id) && block.typeId !== predicate.id) return false;
        return block && block.matches(predicate.id, predicate.states) && !(predicate.except && block.matches(predicate.id, predicate.except));
      });
      return result.ok ? result.value : undefined;
    },
    summonEntity: (dimension, position, initial) => {
      const result = attempt(() => spawnMob(dimension, position, initial)?.id);
      return result.ok ? {success: true, result: 1, ...(result.value !== undefined && {entity: result.value})} : {success: false, error: result.error.message};
    },
    summonDisplay: (dimension, position, type, initial, textFormat, passenger) => {
      const [x, y, z] = position;
      const result = attempt(() => {
        const display = spawnDisplay(bedrockDimension(dimension), {x,y,z}, type, initial, textFormat);
        if (!passenger) return display.id;
        let rider: Entity | undefined;
        try {
          rider = spawnMob(dimension, position, passenger);
          if (!rider) throw Error("Passengers: Bedrock did not summon the passenger");
          mountDisplay(display, rider);
        } catch (error) {
          rider?.remove();
          display.remove();
          throw error;
        }
        return display.id;
      });
      if (!result.ok) console.warn("[je2be] display summon failed: " + result.error.message);
      return result.ok ? {success:true, result:1, entity: result.value} : {success:false,error:result.error.message};
    },
    summonInteraction: (dimension, [x, y, z], initial) => {
      const result = attempt(() => spawnInteraction(bedrockDimension(dimension), {x, y, z}, initial).id);
      return result.ok ? {success: true, result: 1, entity: result.value} : {success: false, error: result.error.message};
    },
    summonMarker: (dimension, [x, y, z], initial, name) => {
      const result = attempt(() => spawnMarker(bedrockDimension(dimension), {x, y, z}, initial, undefined, name).id);
      return result.ok ? {success: true, result: 1, entity: result.value} : {success: false, error: result.error.message};
    },
    killEntity: id => {
      const result = attempt(() => {
        const entity = currentEntity(id);
        if (!entity?.isValid) throw Error(`entity ${id} is unavailable`);
        return killEntity(entity);
      });
      if (!result.ok) return {success: false, error: result.error.message};
      return result.value ? {success: true, result: 1} : {success: false, error: "Bedrock did not kill the entity"};
    },
    worldTime: () => ({timeOfDay: world.getTimeOfDay(), day: world.getDay()}),
    gameRule: name => {
      if (name === BLOCK_LIMIT_RULE) return blockLimit();
      // The Script API spells this one rule differently from the command.
      const property = name === "doDaylightCycle" ? "doDayLightCycle" : name;
      return (world.gameRules as unknown as Record<string, boolean | number | undefined>)[property];
    },
    keepGameRule: (id, value) => { if (id === BLOCK_LIMIT_RULE) changeBlockLimit(value); },
    entities: hint => roster.select(hint),
    entityById: requested => roster.byId(requested, () => {
      const id = currentId(requested);
      if (isDying(id)) return undefined;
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
    }),
    relatedEntities: (id, relation) => {
      const result = attempt(() => {
        const entity = currentEntity(id);
        return entity?.isValid ? relatedEntities(entity, relation)?.flatMap(target => target?.isValid ? [target.id] : []) : [];
      });
      return result.ok ? result.value : [];
    },
    entityMotion: id => {
      const result = attempt(() => { const entity = currentEntity(id); return entity && entityMotion(entity); });
      return result.ok ? result.value : undefined;
    },
    entityUuid: id => {
      const result = attempt(() => { const entity = currentEntity(id); return entity && ensureJavaUuid(entity); });
      return result.ok ? result.value : undefined;
    },
    readEntityField: (id, key) => {
      const result = attempt(() => {
        const entity = currentEntity(id);
        return entity?.isValid ? readEntityField(entity, key) : undefined;
      });
      return result.ok ? result.value : undefined;
    },
    readFallingBlock: id => {
      const result = attempt(() => {
        const entity = currentEntity(id);
        if (!entity?.isValid) throw Error("entity is unavailable");
        if (entity.typeId !== "minecraft:falling_block") return;
        return readFallingBlock(entity) ?? {error: "unsupported entity NBT: Bedrock does not say which block is falling, and nothing the pack followed fell here"};
      });
      return result.ok ? result.value : {error: result.error.message};
    },
    readDisplayNbt: id => {
      const result = attempt(() => {
        const entity = currentEntity(id);
        return entity?.isValid ? readDisplay(entity) : undefined;
      });
      return result.ok ? result.value : undefined;
    },
    writeEntityFields: (id, fields) => {
      const result = attempt(() => {
        const entity = currentEntity(id);
        if (!entity?.isValid) throw Error("entity is unavailable");
        const {mannequinMainhand, mannequinPose} = fields;
        if (mannequinMainhand !== undefined) {
          if (entity.typeId !== mannequinType) throw Error("mainhand update requires a mannequin");
          if (mannequinMainhand) {
            const type = itemIds.get(mannequinMainhand.type) ?? (itemIds.size === 0 ? mannequinMainhand.type : undefined);
            if (!type) throw Error("mannequin mainhand has no unambiguous Bedrock item mapping");
            applyMannequinMainhand(entity, {...mannequinMainhand, type});
          } else applyMannequinMainhand(entity, null);
        }
        applyEntityFields(entity, fields, scores);
        if (mannequinPose !== undefined) entity.setProperty(mannequinPoseProperty, mannequinPose);
      });
      return result.ok ? {success: true, result: 1} : {success: false, error: result.error.message};
    },
    writeEntityTransform: (id, transform) => {
      const result = attempt(() => {
        const entity = currentEntity(id);
        if (!entity?.isValid) throw Error("entity is unavailable");
        applyTransform(entity, transform);
      });
      return result.ok ? {success: true, result: 1} : {success: false, error: result.error.message};
    },
    settleTeleport: (id, moved) => {
      const result = attempt(() => { const entity = currentEntity(id); if (entity?.isValid) { settlePainting(entity); settleFrame(entity); if (moved) groundTeleported(entity); } });
      if (!result.ok) console.warn(`[je2be] entity after tp: ${result.error.message}`);
    },
    spectate: (player, target) => {
      const result = attempt(() => spectate(player, target));
      return result.ok ? {success: true, result: 1} : {success: false, error: result.error.message};
    },
    readEntityAttributes: id => {
      const result = attempt(() => readAttributes(id));
      return result.ok ? result.value : undefined;
    },
    writeEntityAttribute: (id, attribute, record) => {
      const result = attempt(() => writeAttribute(id, attribute, record));
      return result.ok ? {success: true, result: 1} : {success: false, error: result.error.message};
    },
    damageEntity: (id, damage) => {
      const result = attempt(() => damageEntity(id, damage));
      return result.ok ? result.value : {success: false, error: result.error.message};
    },
    readExperience: id => {
      const result = attempt(() => readExperience(id));
      return result.ok ? result.value : undefined;
    },
    writeExperience: (id, level, points) => {
      const result = attempt(() => writeExperience(id, level, points));
      return result.ok ? {success: true, result: 1} : {success: false, error: result.error.message};
    },
    readEntityItemNbt: (id, path, whole) => {
      const result = attempt(() => {
        const entity = currentEntity(id);
        if (!entity?.isValid) throw Error("entity is unavailable");
        return items.read(entity, path, whole);
      });
      return result.ok ? {ok: true, values: result.value} : {ok: false, error: result.error.message};
    },
    writeEntityItemNbt: (id, path, value, merge, options) => {
      const result = attempt(() => {
        const entity = currentEntity(id);
        if (!entity?.isValid) throw Error("entity is unavailable");
        return items.write(entity, path, value, merge, options);
      });
      return result.ok ? result.value : {success: false, error: result.error.message};
    },
    readBlockNbt: (dimension, position, shared = false) => {
      const result = attempt(() => reads.readNbt(dimension, position, shared, () => containers.read(dimension, position)));
      return result.ok ? result.value : undefined;
    },
    editBlockNbt: (dimension, position, edit, textFormat, blocks) => {
      const result = attempt(() => reads.changingAt(dimension, position, () => containers.edit(dimension, position, edit, textFormat, blocks)));
      return result.ok ? result.value : thrown(result.error.message);
    },
    placeContainer: (dimension, position, container, textFormat) => {
      const result = attempt(() => writingBlock(bedrockDimension(dimension), position, container.mode, () => containers.place(dimension, position, container, textFormat)));
      return result.ok ? result.value : thrown(result.error.message);
    },
    blockNbtStore: (dimension, position, path) => {
      const result = attempt(() => blockNbtStore(dimension, position, path));
      if (!result.ok) return {success: false, error: result.error.message};
      const store = result.value;
      if (typeof store !== "function") return store;
      return value => {
        const written = attempt(() => reads.changingAt(dimension, position, () => store(value)));
        return written.ok ? written.value : {success: false, error: written.error.message};
      };
    },
    isBlockLoaded: (dimension, [x, y, z]) => {
      const result = attempt(() => dimensionOf(bedrockDimension(dimension)).getBlock({x, y, z}));
      return result.ok && result.value !== undefined;
    },
    isLoaded: (dimension, [x, , z]) => {
      const result = attempt(() => {
        const target = dimensionOf(bedrockDimension(dimension));
        // Java checks the chunk column even when the condition's Y is outside the build range.
        return target.isChunkLoaded({x, y: target.heightRange.min, z});
      });
      return result.ok && result.value;
    },
    readBiome: (dimension, [x, y, z]) => {
      const result = attempt(() => javaBiomeId(dimensionOf(bedrockDimension(dimension)).getBiome({x, y, z}).id));
      return result.ok ? result.value : undefined;
    },
    get nativeBlockConditions() { return chainCommands() !== undefined; },
    hasNativeBlockCondition: source => chainCommands()?.has(source) ?? false,
    readBlockCandidates: readCandidates,
    readBlock: (dimension, position) => {
      const candidates = readCandidates(dimension, position);
      return Array.isArray(candidates) && candidates.length === 1 ? candidates[0] : undefined;
    },
    placeLectern: (dimension, position, book, keep) => writingBlock(bedrockDimension(dimension), position, "replace", () => placeLectern(bedrockDimension(dimension), position, book, keep)),
    runNative,
    blockWriteRun,
  };
}
