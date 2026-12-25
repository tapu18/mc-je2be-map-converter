import type { EntityHint, RuntimeEntity } from "@je2be/core/host";
import { javaEntityType } from "@je2be/core/host";
import { world, type Entity, type EntityQueryOptions } from "@minecraft/server";
import { NATIVE_FAILED } from "./diagnostics.ts";
import { isDying } from "./entity-state.ts";
import { orderId } from "./replaced-entities.ts";
import { dimensions, runtimeEntity } from "./runtime-entity.ts";
import { sortBySpawnOrder } from "./spawn-order.ts";

// `@e` の列挙（#736、#1281）と、同じ tick の中での使い回し（#1321）、種類とタグの索引（#1505）。

type Listing = {readonly tags: readonly string[]; readonly playersOnly: boolean; readonly entities: readonly Listed[]};

/**
 * Host operations that cannot add, remove, move or tag an entity. Any other one, or one that this list does not know,
 * makes the next selection enumerate again. Block writes are not here: they can drop items.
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
/** Commands that change nothing but their targets, so one for which BE counted no target changed nothing. */
const changesTargets = (command: string): boolean => !/["\n]/.test(command) && /^(?:execute .* run )?(?:kill|effect|tp|teleport)(?: |$)/.test(command);

/** Fields that `writeEntityFields` can write without adding, removing, moving or replacing an entity. */
const passiveFields: ReadonlySet<string> = new Set(["tags", "name", "data", "display", "interactionFields"]);
/** Whether a host operation summons one entity and touches no other. A mob can bring riders or llamas, or replace one. */
const summonsOne = (name: string, args: readonly unknown[]): boolean =>
  name === "summonMarker" || name === "summonInteraction" || name === "summonDisplay" && args[5] === undefined;

/** An entity in the roster. Its type never changes; its tags are read once until a command may have changed some. */
class Listed {
  readonly entity: Entity;
  readonly id: string;
  readonly dimension: string;
  private readonly roster: EntityRoster;
  private knownType: string | undefined;
  private knownTags: string[] | undefined;
  private readAt = -1;
  constructor(roster: EntityRoster, entity: Entity, id: string, dimension: string) {
    this.roster = roster;
    this.entity = entity;
    this.id = id;
    this.dimension = dimension;
  }
  get type(): string { return this.knownType ??= javaEntityType(this.entity.typeId); }
  get tags(): string[] {
    const {version} = this.roster;
    if (version === undefined) return this.entity.getTags();
    if (!this.knownTags || this.readAt !== version) {
      this.knownTags = this.entity.getTags();
      this.readAt = version;
    }
    return this.knownTags;
  }
}

/** All loaded entities, and once `tags` is there, those with each tag. */
type Index = {readonly all: Listed[]; tags?: Map<string, Listed[]> | undefined; readonly changed: Set<string>};

/**
 * Asking BE for the entities with some tags costs about as much as reading this many entities for the index (#1505).
 * Between changes, the roster asks BE until that has cost as much as the index would. So a tick that changes entities
 * after every few selections never pays more than about twice the cheaper way.
 */
const QUERY_COST = 60;

/**
 * The loaded entities in Java's order. Inside a tick the world changes only through the session, so listings, and an index
 * of the tags of every entity (#1505), are kept until something that may change them runs. Positions and the rest are read
 * again by the new wrappers that each selection gets.
 */
export class EntityRoster {
  private kept: Map<string, Listing> | undefined;
  private index: Index | undefined;
  /** Tag queries sent to BE since the last change. */
  private queries = 0;
  /** Entities at the last full enumeration. */
  private size = 0;
  /** Depth of running operations that can change entities. */
  private changes = 0;
  private tagVersion = 0;

  /** Changes whenever tags read before may be old. Undefined while they can change at any point. */
  get version(): number | undefined { return this.kept && !this.changes ? this.tagVersion : undefined; }

  /** Start keeping listings, until `end`. */
  begin(): void { this.kept = new Map(); this.forget(); }
  end(): void { this.kept = undefined; this.forget(); }

  private forget(): void {
    this.kept?.clear();
    this.index = undefined;
    this.queries = 0;
    this.tagVersion++;
  }
  /** Any tag of any entity may have changed, but nothing else. */
  private forgetTags(): void {
    for (const [key, {tags}] of this.kept ?? []) if (tags.length) this.kept!.delete(key);
    if (this.index) this.index.tags = undefined;
    this.queries = 0;
    this.tagVersion++;
  }
  private forgetTag(tag: string): void {
    for (const [key, {tags}] of this.kept ?? []) if (tags.includes(tag)) this.kept!.delete(key);
    this.index?.changed.add(tag);
    this.tagVersion++;
  }

  /** Run something during which nothing kept is used. The caller forgets what it changed. */
  private during<T>(run: () => T): T {
    this.changes++;
    try { return run(); } finally { this.changes--; }
  }

  /**
   * Run something that can change the world at any point. Nothing is kept meanwhile: a Bedrock implementation (#1152) or
   * a Bedrock function can select entities between its own changes.
   */
  changing<T>(run: () => T): T {
    this.forget();
    return this.during(run);
  }

  /** Run a host operation that is not in `rosterBlindHost`. */
  operation<T>(name: string, args: readonly unknown[], run: () => T): T {
    if (!this.kept || this.changes) return this.changing(run);
    if (name === "writeEntityFields") {
      const fields = Object.entries(args[1] as object).flatMap(([key, value]) => value === undefined ? [] : [key]);
      if (!fields.every(key => passiveFields.has(key))) return this.changing(run);
      try { return this.during(run); } finally { if (fields.includes("tags")) this.forgetTags(); }
    }
    if (!summonsOne(name, args)) return this.changing(run);
    let added = false;
    try {
      const result = this.during(run), {success, entity} = result as {success: boolean; entity?: string};
      added = success && entity !== undefined && this.add(entity);
      return result;
    } finally { if (!added) this.forget(); }
  }

  /** Take a new entity into the index, and forget the listings that lack it. False when its place is not the last. */
  private add(id: string): boolean {
    const {index} = this, entity = world.getEntity(id);
    if (!entity?.isValid) return false;
    const listed = new Listed(this, entity, id, entity.dimension.id), {tags} = listed;
    if (index) {
      const last = index.all.at(-1);
      if (last && sortBySpawnOrder([last, listed], one => orderId(one.id))[1] !== listed) return false;
      index.all.push(listed);
      if (index.tags) for (const tag of tags) addTo(index.tags, tag, listed);
    }
    for (const [key, listing] of this.kept!) if (!listing.playersOnly && listing.tags.every(tag => tags.includes(tag))) this.kept!.delete(key);
    return true;
  }

  /** Run a delegated command and forget what it may have changed. */
  native<T extends {success?: boolean; error?: string}>(command: string, run: () => T): T {
    if (!this.kept || rosterBlindNative(command)) return run();
    const tag = changedTag(command);
    if (this.changes || tag === undefined && !changesTargets(command)) return this.changing(run);
    let unchanged = false;
    try {
      const result = this.during(run);
      // BE counted no target.
      unchanged = result.success === false && result.error === NATIVE_FAILED;
      return result;
    } finally {
      if (!unchanged) { if (tag === undefined) this.forget(); else this.forgetTag(tag); }
    }
  }

  // Java lists @e in the order entities joined the world; getEntities() does not (#736).
  // With a hint, the rest is left out before any is wrapped: BE's filter and the index keep entities with every tag, as the
  // selection does, and players are the only entities Java's type maps from BE's player (#1281).
  select(hint?: EntityHint): RuntimeEntity[] {
    const entities = this.listing(hint?.tags ?? [], hint?.playersOnly ?? false), type = hint?.type;
    const out: RuntimeEntity[] = [];
    for (const listed of entities) {
      if (type !== undefined && listed.type !== type) continue;
      out.push(runtimeEntity(listed.entity, listed.dimension, undefined, listed.id, listed));
    }
    return out;
  }

  private listing(tags: readonly string[], playersOnly: boolean): readonly Listed[] {
    const kept = this.changes ? undefined : this.kept;
    if (!kept) return this.enumerate(tags, playersOnly);
    if (!tags.length && !playersOnly) return this.all().all;
    const key = JSON.stringify([playersOnly, ...tags]);
    let entities = kept.get(key)?.entities;
    if (!entities) {
      entities = tags.length ? this.tagged(tags, playersOnly) : this.enumerate(tags, playersOnly);
      kept.set(key, {tags, playersOnly, entities});
    }
    return entities;
  }

  private all(): Index {
    if (!this.index) {
      this.index = {all: this.enumerate([], false), changed: new Set()};
      this.size = this.index.all.length;
    }
    return this.index;
  }

  private tagged(tags: readonly string[], playersOnly: boolean): readonly Listed[] {
    let {index} = this;
    if (!index?.tags || tags.some(tag => index!.changed.has(tag))) {
      if (this.queries * QUERY_COST < this.size) {
        this.queries++;
        return this.enumerate(tags, playersOnly);
      }
      index = this.all();
      index.changed.clear();
      index.tags = new Map();
      for (const listed of index.all) for (const tag of listed.tags) addTo(index.tags, tag, listed);
      this.queries = 0;
    }
    const lists = tags.map(tag => index.tags!.get(tag) ?? []);
    const shortest = lists.reduce((a, b) => b.length < a.length ? b : a);
    // A copy: `add` appends to the index's own lists.
    return shortest.filter(listed => tags.every(tag => listed.tags.includes(tag)) && (!playersOnly || listed.type === "minecraft:player"));
  }

  private enumerate(tags: readonly string[], playersOnly: boolean): Listed[] {
    const query: EntityQueryOptions = {};
    if (tags.length) query.tags = [...tags];
    if (playersOnly) query.type = "minecraft:player";
    const loaded: Listed[] = [];
    for (const dimension of dimensions) {
      const source = world.getDimension(dimension);
      for (const entity of source.getEntities(query)) {
        // BE answers a player query with the players of every dimension (#1281).
        if (playersOnly && entity.dimension.id !== source.id) continue;
        // Read each ID once: the wrapper keeps it for the sort and the selector.
        const id = entity.id;
        if (!isDying(id)) loaded.push(new Listed(this, entity, id, dimension));
      }
    }
    return sortBySpawnOrder(loaded, listed => orderId(listed.id));
  }
}

function addTo(lists: Map<string, Listed[]>, tag: string, listed: Listed): void {
  const list = lists.get(tag);
  if (list) list.push(listed); else lists.set(tag, [listed]);
}
