import type { EntityHint, RuntimeEntity } from "@je2be/core/host";
import { javaEntityType } from "@je2be/core/host";
import type { Entity, EntityQueryOptions } from "@minecraft/server";
import { NATIVE_FAILED } from "./diagnostics.ts";
import { dimensionOf } from "./dimension.ts";
import { isDying } from "./entity-state.ts";
import { orderId } from "./replaced-entities.ts";
import { dimensions, runtimeEntity } from "./runtime-entity.ts";
import { sortBySpawnOrder } from "./spawn-order.ts";

// `@e` の列挙（#736、#1281）と `@s` などの ID での解決の、同じ tick の中での使い回し（#1321、#1507）。

/** An entity never changes its type. It is read when a selection first asks for one. */
type Listed = {readonly entity: Entity; readonly id: string; readonly dimension: string; type?: string};
type Listing = {readonly tags: readonly string[]; readonly entities: readonly Listed[]};

/**
 * Host operations that cannot add, remove, move, turn or tag an entity, nor change the game mode or level of a player.
 * Any other one, or one that this list does not know, makes the next selection or lookup ask Bedrock again. Block writes
 * are not here: they can drop items.
 */
export const rosterBlindHost: ReadonlySet<string> = new Set([
  "entities", "entityById", "random", "takeRewards", "broadcast", "entityPredicateFlag", "readEntityEffect", "readEntityEquipment", "readEntitySlot", "lookedAtEntity", "readFluid", "readDisplayNbt", "readFallingBlock", "isBlockLoaded", "relatedEntities", "entityMotion", "entityUuid",
  "readEntityField", "readEntityItemNbt", "hasNativeBlockCondition", "readBlock", "readBlockCandidates", "matchBlock", "readBlockNbt", "worldSpawn", "isLoaded", "readBiome", "heightmapY", "worldTime", "gameRule",
  "shuffle", "diagnostic", "unsupportedLine", "readEntityAttributes", "readExperience",
]);

/** Sounds, particles, messages and gamerule queries, behind any `execute`. Quoted text that looks like a command is not trusted. */
function rosterBlindNative(command: string): boolean {
  return !command.includes("\n") && command.split(/\srun\s+/).every((part, i) => i === 0 && part.startsWith("execute ")
    || /^(?:particle|playsound|stopsound|say|tellraw|titleraw|title)\s|^gamerule \S+$|^execute\s/.test(part));
}
/** The tag that a `tag … add|remove` changes, when the command is that and nothing else. */
function changedTag(command: string): string | undefined {
  return /["\n]/.test(command) ? undefined : /^(?:execute .* run )?tag .+ (?:add|remove) (\S+)$/.exec(command)?.[1];
}

/**
 * The loaded entities in Java's order. Inside a tick the world changes only through the session, so a listing is kept
 * until something that may change it runs. Only which entities there are is kept: each selection gets new wrappers, which
 * read positions, tags and the rest again. An entity looked up by its ID is kept with what has been read of it (#1507),
 * so it is also forgotten when its own tags change.
 */
export class EntityRoster {
  private kept: Map<string, Listing> | undefined;
  private readonly found = new Map<string, RuntimeEntity>();
  /** Depth of `changing`. */
  private changes = 0;

  /** Start keeping listings, until `end`. */
  begin(): void { this.kept = new Map(); this.found.clear(); }
  end(): void { this.kept = undefined; this.found.clear(); }

  /**
   * Run something that can change the world at any point. Nothing is kept meanwhile: a Bedrock implementation (#1152) or
   * a Bedrock function can select entities between its own changes.
   */
  changing<T>(run: () => T): T {
    this.kept?.clear();
    this.found.clear();
    this.changes++;
    try { return run(); } finally { this.changes--; }
  }

  /** Run a delegated command and forget what it may have changed. */
  native<T extends {success?: boolean; error?: string}>(command: string, run: () => T): T {
    if (!this.kept || rosterBlindNative(command)) return run();
    const tag = changedTag(command);
    if (tag === undefined) return this.changing(run);
    let unchanged = false;
    try {
      const result = run();
      // BE counted no target.
      unchanged = result.success === false && result.error === NATIVE_FAILED;
      return result;
    } finally {
      if (!unchanged) {
        this.found.clear();
        for (const [key, {tags}] of this.kept) if (tags.includes(tag)) this.kept.delete(key);
      }
    }
  }

  // Java lists @e in the order entities joined the world; getEntities() does not (#736).
  // With a hint, BE leaves out the rest before any is wrapped: its filter keeps entities with every tag, as the selection
  // does, and players are the only entities Java's type maps from BE's player (#1281).
  select(hint?: EntityHint): RuntimeEntity[] {
    const {entities} = this.listing(hint?.tags ?? [], hint?.playersOnly ?? false), type = hint?.type;
    const out: RuntimeEntity[] = [];
    for (const listed of entities) {
      if (type !== undefined && (listed.type ??= javaEntityType(listed.entity.typeId)) !== type) continue;
      out.push(runtimeEntity(listed.entity, listed.dimension, undefined, listed.id));
    }
    return out;
  }

  /** The entity with this ID, from `find` unless it is kept. An absent one is looked up again. */
  byId(id: string, find: () => RuntimeEntity | undefined): RuntimeEntity | undefined {
    if (!this.kept || this.changes) return find();
    let entity = this.found.get(id);
    if (!entity && (entity = find())) this.found.set(id, entity);
    return entity;
  }

  private listing(tags: readonly string[], playersOnly: boolean): Listing {
    const kept = this.changes ? undefined : this.kept;
    const key = JSON.stringify([playersOnly, ...tags]);
    let listing = kept?.get(key);
    if (!listing) {
      listing = {tags, entities: dimensions.flatMap(dimension => enumerate(dimension, tags, playersOnly))};
      kept?.set(key, listing);
    }
    return listing;
  }
}

function enumerate(dimension: string, tags: readonly string[], playersOnly: boolean): Listed[] {
  const query: EntityQueryOptions = {};
  if (tags.length) query.tags = [...tags];
  if (playersOnly) query.type = "minecraft:player";
  const source = dimensionOf(dimension);
  const loaded: Listed[] = [];
  for (const entity of source.getEntities(query)) {
    // BE answers a player query with the players of every dimension (#1281).
    if (playersOnly && entity.dimension.id !== source.id) continue;
    // Read each ID once: the wrapper keeps it for the sort and the selector.
    const id = entity.id;
    if (!isDying(id)) loaded.push({entity, id, dimension});
  }
  return sortBySpawnOrder(loaded, listed => orderId(listed.id));
}
