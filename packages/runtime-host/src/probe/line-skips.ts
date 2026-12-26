import type { CommandIR, EntityHint, ExecutionContext, ExecutionHost, Outcome, RuntimeEntity, RuntimeState } from "@je2be/core/host";
import type { LineSkipper } from "../probe-hooks.ts";
import { usesPosition } from "./line-source.ts";

// Leave out function lines that would change nothing (#1593, an experiment that converted worlds do not have).
//
// A line that changed nothing is kept with everything it read. A write drops the lines that read what it changed, and the
// lines that called them, so a kept line costs one lookup. Whether a line is left out is decided when its turn comes: the
// order within the tick stays. Only lines that changed nothing are kept, so nothing has to be written in their place.
//
// Between ticks Bedrock and players change things without telling. What the kept lines read of the world is read again
// before the first line of a tick, and after an operation that may have changed it.

/** One thing that lines read. */
class Cell {
  readonly readers = new Set<Kept>();
}
/** One thing that can change without the runtime: `read` gives what the readers saw, to compare. */
class WorldCell extends Cell {
  readonly read: () => unknown;
  seen: unknown;
  /** Not compared any more, because no kept line depends on it. The next reader takes the current value. */
  stale = true;
  /** Only the runtime writes it, so a new tick does not make it doubtful. */
  readonly own: boolean;
  constructor(read: () => unknown, own = false) { super(); this.read = read; this.own = own; }
}
class QueryCell extends Cell {
  readonly tags: readonly string[];
  readonly without: readonly string[];
  readonly type: string | undefined;
  constructor(hint: EntityHint | undefined) {
    super();
    this.tags = hint?.tags ?? [];
    this.without = hint?.without ?? [];
    this.type = hint?.playersOnly ? "minecraft:player" : hint?.type;
  }
  /** Whether an entity is in the answer, whatever it has of `ignored`. */
  matches({type, tags}: Known, ignored?: string): boolean {
    return (this.type === undefined || this.type === type) && this.tags.every(tag => tag === ignored || tags.includes(tag))
      && !this.without.some(tag => tag !== ignored && tags.includes(tag));
  }
}

/** What is kept of one line in one context. */
class Kept {
  readonly line: Line;
  readonly context: ExecutionContext;
  /** Called from a command-block chain, which can run a block condition as a command. */
  readonly chain: boolean;
  readonly cells = new Set<Cell>();
  /** Lines that called this one, and those that it called, when either was kept. */
  readonly callers = new Set<Kept>();
  readonly called = new Set<Kept>();
  outcome: Outcome | undefined;
  valid = false;
  running = false;
  /** While it runs: nothing changed so far, and every read could be followed. */
  quiet = false;
  runs = 0;
  /** Verification: the outcome it would have had if left out. */
  expected: Outcome | undefined;
  constructor(line: Line, context: ExecutionContext, chain: boolean) { this.line = line; this.context = context; this.chain = chain; }
}
interface Line { positional: boolean; kept: Map<string | undefined, Kept[]> }
interface StorageUse { reads: Map<string, Set<string>>; target?: {id: string; keys: string[]; op: string}; stores: Map<string, Set<string>> }
interface Frame { kept: Kept; ir: CommandIR; caller: Frame | undefined; storage: string[] | undefined; hidden: boolean }
interface Known { type: string; tags: readonly string[]; dimension: string; seen: number }
/** The cells of one entity. */
interface EntityCells { exists?: Cell; allTags?: Cell; tags?: Map<string, Cell>; world: Map<string, WorldCell> }

export type SkipMode = "skip" | "check";
export interface SkipCounts {
  ticks: number;
  /** Lines that ran with a record of their own, and those that ran without one. */
  ran: number; unkept: number;
  /** Lines left out; when checking, those that would have been, not counting lines below another one. */
  skipped: number;
  /** When checking: every line compared, also below another one, and those with another outcome or an effect. */
  checked: number; mismatches: number;
  /** Reads noted by lines that ran, and the first of each by a record. */
  reads: number; linked: number;
  /** Changes told to the cells, and the records they dropped. */
  changes: number; dropped: number;
  /** Things of the world compared, and full or partial comparisons of the entities. */
  compared: number; listings: number; settles: number;
  /** At the end: records, those that would be left out, cells and links between both. */
  kept: number; valid: number; cells: number; links: number;
  /** With `timed`: ms at the start of the ticks, comparing after writes, and telling changes. */
  ms: {start: number; settle: number; tell: number};
  /** Lines that changed something or read what cannot be followed, by the first reason. */
  reasons: Record<string, number>;
  /** Dropped records by what changed. */
  causes: Record<string, number>;
}

const PLACES = 4;
const ENTITIES = 1, TAGS = 2, PLACE = 4, FIELDS = 8, BLOCKS = 16, OTHER = 32, ALL = 63;
/** What each host operation that writes may change besides what `after` tells exactly. Others may change everything. */
const effects: Readonly<Record<string, number>> = {
  random: 0, shuffle: 0, broadcast: 0, worldTime: 0, showClickText: 0, readEntityAttributes: 0,
  summonMarker: 0, summonInteraction: 0, summonDisplay: 0, summonEntity: 0,
  killEntity: ENTITIES | PLACE | FIELDS, writeEntityFields: 0, writeEntityTransform: 0, settleTeleport: 0,
  spectate: PLACE, writeExperience: PLACE | FIELDS, writeEntityAttribute: PLACE | FIELDS,
  editBlockNbt: BLOCKS | ENTITIES, blockNbtStore: 0, placeContainer: BLOCKS | ENTITIES, placeSign: BLOCKS | ENTITIES, placeLectern: BLOCKS | ENTITIES, writeBlock: BLOCKS | ENTITIES,
};
/** Delegated commands that change nothing a line can read. */
const passing = /^(?:particle|playsound|stopsound|say|tellraw|titleraw|title|me|msg|tell|w)$/;
/** Reads whose answer is compared by reading again, by what may change it. */
const entityReads = new Set(["entityPredicateFlag", "readEntityEffect", "readEntityEquipment", "readEntitySlot", "lookedAtEntity", "relatedEntities", "entityMotion", "entityUuid", "readEntityField", "readFallingBlock", "readDisplayNbt", "readEntityItemNbt", "readExperience"]);
const blockReads = new Set(["readFluid", "isBlockLoaded", "readBlock", "readBlockCandidates", "readBlockNbt", "matchBlock", "heightmapY"]);
const otherReads = new Set(["worldSpawn", "isLoaded", "readBiome", "gameRule"]);
/** Called by the session itself, or only to report. */
const ignored = new Set(["diagnostic", "unsupportedLine", "functionFailure", "functionStarted", "executionCharged", "hasNativeBlockCondition", "takeRewards"]);
/** Entities without drops, riders or a body: nothing else changes with them. */
const inert = /^minecraft:(?:marker|interaction|\w+_display)$/;
const NATIVE_FAILED = "native command failed";

const encode = (value: unknown): unknown => typeof value !== "object" || value === null ? value
  : JSON.stringify(value, (_, part: unknown) => part instanceof Map ? {entries: [...part]} : typeof part === "bigint" ? `${part}L`
    : ArrayBuffer.isView(part) ? Array.from(part as unknown as ArrayLike<number | bigint>, String) : part);
/** Without the NBT, which costs much to read. A line that asks for it is not kept. */
const blockStates = (value: unknown): unknown => Array.isArray(value) ? value.map(({id, states}: {id: string; states: object}) => [id, states])
  : value && !("error" in (value as object)) ? [(value as {id: string}).id, (value as {states: object}).states] : value;
const sameOutcome = (a: Outcome, b: Outcome): boolean => a.success === b.success && !a.returned === !b.returned && !a.explicitReturn === !b.explicitReturn && !a.abandoned === !b.abandoned
  && (a.success ? a.result === (b as {result: number}).result : a.error === (b as {error: string}).error);

type Nodes = NonNullable<CommandIR["command"]>["nodes"];
type PathNode = {kind: string; key?: string};
/** The first key of a path, or "" for one that can reach every key. */
const firstKey = (path: readonly unknown[] | undefined): string => { const first = path?.[0] as PathNode | undefined; return first?.kind === "key" ? first.key! : ""; };

/** Which top-level keys of which storage a line names, and which it writes. */
function storageUse(ir: CommandIR): StorageUse {
  const reads = new Map<string, Set<string>>(), stores = new Map<string, Set<string>>();
  const use: StorageUse = {reads, stores};
  const note = (map: Map<string, Set<string>>, id: string, key: string) => { const keys = map.get(id); if (keys) keys.add(key); else map.set(id, new Set([key])); };
  const walk = (nodes: Nodes) => {
    for (const [i, {value}] of nodes.entries()) {
      if (value?.kind !== "resource" || nodes[i - 1]?.name !== "storage") continue;
      const path = nodes.slice(i + 1).find(node => node.value?.kind === "nbtPath" || node.value?.kind === "resource")?.value;
      note(reads, value.id, path?.kind === "nbtPath" ? firstKey(path.path) : "");
    }
  };
  for (let line: CommandIR | undefined = ir; line; line = line.command?.run) {
    for (const step of line.context) {
      walk(step.nodes);
      const [, kind, id, path] = step.nodes;
      if (step.kind === "store" && kind?.name === "storage" && id?.value?.kind === "resource") note(stores, id.value.id, path?.value?.kind === "nbtPath" ? firstKey(path.value.path) : "");
    }
    const {command} = line;
    if (!command) continue;
    walk(command.nodes);
    const [op, kind, id] = command.nodes;
    if (command.name !== "data" || op?.name === "get" || kind?.name !== "storage" || id?.value?.kind !== "resource") continue;
    const path = command.nodes.find(node => node.name === (op?.name === "modify" ? "targetPath" : "path"))?.value;
    const nbt = command.nodes.find(node => node.name === "nbt")?.value;
    const keys = op?.name === "merge" ? nbt?.kind === "nbt" && nbt.value.type === "compound" ? [...nbt.value.value.keys()] : [""] : [firstKey(path?.kind === "nbtPath" ? path.path : undefined)];
    use.target = {id: id.value.id, keys, op: op?.name === "modify" ? command.nodes[4]?.name ?? "" : op?.name ?? ""};
    for (const key of keys) note(reads, id.value.id, key);
  }
  return use;
}

/** An entity whose attributes are noted when a line looks at them. */
class Followed implements RuntimeEntity {
  readonly #entity: RuntimeEntity;
  readonly #skips: LineSkips;
  readonly #hint: EntityHint | undefined;
  constructor(entity: RuntimeEntity, skips: LineSkips, hint?: EntityHint) { this.#entity = entity; this.#skips = skips; this.#hint = hint; }
  // Neither changes while the entity exists, and nor does the name of a player. Other entities have none.
  get id() { return this.#entity.id; }
  get type() { return this.#entity.type; }
  get name() { return this.#entity.name; }
  get tags() { this.#skips.readTags(this.id); return this.#entity.tags; }
  hasTag(tag: string): boolean {
    // The selection already depends on who has the tags it asked for.
    if (!this.#hint?.tags.includes(tag) && !this.#hint?.without?.includes(tag)) this.#skips.readTag(this.id, tag);
    return this.#entity.tags.includes(tag);
  }
  get dimension() { this.#skips.readEntity(this.id, "position"); return this.#entity.dimension; }
  get position() { this.#skips.readEntity(this.id, "position"); return this.#entity.position; }
  get rotation() { this.#skips.readEntity(this.id, "rotation"); return this.#entity.rotation; }
  get eyeHeight() { this.#skips.readEntity(this.id, "eyeHeight"); return this.#entity.eyeHeight; }
  get boundingBox() { this.#skips.readEntity(this.id, "boundingBox"); return this.#entity.boundingBox!; }
  get gamemode() { if (this.type === "minecraft:player") this.#skips.readEntity(this.id, "gamemode"); return this.#entity.gamemode; }
  get level() { if (this.type === "minecraft:player") this.#skips.readEntity(this.id, "level"); return this.#entity.level; }
}
type Attribute = "position" | "rotation" | "eyeHeight" | "boundingBox" | "gamemode" | "level";

export interface SkipOptions {
  mode: SkipMode;
  /** Measure the parts, which costs some time itself. */
  timed?: boolean;
  /** Entities as Bedrock has them, in any order. */
  list: () => readonly RuntimeEntity[];
  report?: (message: string) => void;
}

export class LineSkips implements LineSkipper {
  readonly counts: SkipCounts = {ticks: 0, ran: 0, unkept: 0, skipped: 0, checked: 0, mismatches: 0, reads: 0, linked: 0, changes: 0, dropped: 0, compared: 0, listings: 0, settles: 0,
    kept: 0, valid: 0, cells: 0, links: 0, ms: {start: 0, settle: 0, tell: 0}, reasons: {}, causes: {}};
  readonly #options: SkipOptions;
  readonly #host: ExecutionHost;
  readonly #lines = new WeakMap<CommandIR, Line>();
  readonly #uses = new WeakMap<CommandIR, StorageUse>();
  readonly #all = new Set<Kept>();
  readonly #byExecutor = new Map<string, Set<Kept>>();
  #frame: Frame | undefined;
  #ticking = false;
  #first = false;
  /** Depth of running host operations that write. Lines inside one are not followed. */
  #writing = 0;
  #dirty = 0;
  readonly #doubtful = new Set<string>();
  #selected: "unchanged" | "retagged" | undefined;
  #stamp = 0;
  readonly #known = new Map<string, Known>();
  readonly #entities = new Map<string, EntityCells>();
  readonly #queries = new Map<string, QueryCell>();
  readonly #blocks = new Map<string, WorldCell>();
  readonly #others = new Map<string, WorldCell>();
  readonly #scores = new Map<string, Map<string, Cell>>();
  readonly #storage = new Map<string, Map<string, Cell>>();
  readonly #advancements = new Map<string, Cell>();
  readonly #holders = new Cell();
  readonly #predicates = new WeakMap<object, number>();
  #predicateCount = 0;
  #entityById: NonNullable<ExecutionHost["entityById"]>;

  constructor(state: RuntimeState, options: SkipOptions) {
    this.#options = options;
    this.#host = state.host!;
    this.#entityById = state.host!.entityById!.bind(state.host);
    this.#followScores(state.scores);
    this.#followState(state);
    this.#followHost(state.host as unknown as Record<string, unknown>);
  }

  // The tick

  begin(): void {
    this.#ticking = this.#first = true;
    this.#frame = undefined;
    this.#writing = 0;
    this.#dirty = ALL;
    this.counts.ticks++;
  }
  end(): void { this.#ticking = false; this.#frame = undefined; }
  aside<T>(run: () => T): T {
    const frame = this.#frame;
    this.#frame = undefined;
    try { return run(); } finally { this.#frame = frame; }
  }
  worldChanged(): void { if (!this.#writing) this.#dirty = ALL; }

  // Function lines

  get #following(): boolean { return this.#ticking && this.#writing === 0; }

  enter(ir: CommandIR, context: ExecutionContext, keep: boolean, name: string, number: number): Outcome | undefined {
    if (!this.#following) return;
    if (this.#dirty || this.#doubtful.size) this.#settle();
    const caller = this.#frame;
    let kept = keep ? this.#find(ir, context) : undefined;
    // A line of an expanded macro is new every time, and a line that calls itself has one record: the caller's gets the reads.
    if (!kept || kept.running) {
      this.counts.unkept++;
      // Without a caller there is nothing to keep, so an unused record takes them.
      kept = caller?.kept ?? new Kept({positional: false, kept: new Map()}, context, false);
      this.#frame = {kept, ir, caller, storage: undefined, hidden: caller?.hidden ?? false};
      return;
    }
    let hidden = caller?.hidden ?? false;
    kept.expected = undefined;
    if (kept.valid) {
      if (caller) this.#call(caller.kept, kept);
      if (!hidden) this.counts.skipped++;
      if (this.#options.mode === "skip") return kept.outcome;
      this.counts.checked++;
      kept.expected = kept.outcome;
      hidden = true;
    }
    this.counts.ran++;
    // Links of earlier runs only drop the record more often than needed. Start over now and then.
    if (++kept.runs % 32 === 0) this.#unlink(kept);
    kept.running = kept.quiet = true;
    this.#frame = {kept, ir, caller, storage: undefined, hidden};
    this.#place = `${name}:${number}`;
    return;
  }
  #place = "";

  leave(outcome: Outcome): void {
    const frame = this.#frame;
    if (!frame || !this.#following) return;
    const {kept, caller} = frame;
    if (frame.storage) this.#storageWritten(frame, outcome);
    this.#frame = caller;
    if (outcome.rewards?.length) this.#changed("rewards", kept);
    if (!kept.running || kept === caller?.kept) return;
    kept.running = false;
    if (caller) this.#call(caller.kept, kept);
    const {expected} = kept;
    if (expected && (!kept.quiet || !sameOutcome(expected, outcome))) this.#mismatch(frame, expected, outcome);
    if (kept.quiet) {
      kept.outcome = outcome;
      kept.valid = true;
    } else {
      if (kept.valid) this.#drop(kept, "ran again");
      if (caller) caller.kept.quiet = false;
    }
  }

  #mismatch({kept, ir}: Frame, expected: Outcome, outcome: Outcome): void {
    this.counts.mismatches++;
    const cells = [...kept.cells].map(cell => cell.constructor.name).join(",");
    this.#options.report?.(`${ir.source} as ${kept.context.executor ?? "server"}: kept ${JSON.stringify(expected)}, ran ${JSON.stringify(outcome)}${kept.quiet ? "" : `, changed something (${this.#lastReason})`}; near ${this.#place}; reads ${cells.slice(0, 200)}`.replace(/\s*\n\s*/g, " "));
  }

  #find(ir: CommandIR, context: ExecutionContext): Kept {
    let line = this.#lines.get(ir);
    if (!line) this.#lines.set(ir, line = {positional: usesPosition(ir.source) || /\b(?:function|over)\b/.test(ir.source), kept: new Map()});
    const {executor} = context, chain = this.#host.nativeBlockConditions === true;
    let list = line.kept.get(executor);
    if (!list) line.kept.set(executor, list = []);
    for (const kept of list) if (kept.chain === chain && this.#sameContext(line, kept.context, context)) return kept;
    if (list.length === PLACES) this.#forget(list.find(kept => !kept.running) ?? list[0]!);
    const kept = new Kept(line, context, chain);
    list.push(kept);
    this.#all.add(kept);
    if (executor !== undefined) {
      const own = this.#byExecutor.get(executor);
      if (own) own.add(kept); else this.#byExecutor.set(executor, new Set([kept]));
    }
    return kept;
  }
  #sameContext({positional}: Line, a: ExecutionContext, b: ExecutionContext): boolean {
    return a === b || a.dimension === b.dimension && a.anchor === b.anchor
      && (!positional || a.position[0] === b.position[0] && a.position[1] === b.position[1] && a.position[2] === b.position[2] && a.rotation[0] === b.rotation[0] && a.rotation[1] === b.rotation[1]);
  }
  #call(caller: Kept, called: Kept): void {
    if (!caller.running || caller === called || called.callers.has(caller)) return;
    called.callers.add(caller);
    caller.called.add(called);
  }
  #unlink(kept: Kept): void {
    for (const cell of kept.cells) cell.readers.delete(kept);
    for (const called of kept.called) called.callers.delete(kept);
    kept.cells.clear();
    kept.called.clear();
  }
  /** Remove a record for good, with the lines that relied on it. */
  #forget(kept: Kept): void {
    this.#drop(kept, "forgotten", true);
    this.#unlink(kept);
    for (const caller of kept.callers) caller.called.delete(kept);
    kept.callers.clear();
    this.#all.delete(kept);
    const {executor} = kept.context, list = kept.line.kept.get(executor);
    if (list) { const left = list.filter(other => other !== kept); if (left.length) kept.line.kept.set(executor, left); else kept.line.kept.delete(executor); }
    if (executor !== undefined) this.#byExecutor.get(executor)?.delete(kept);
  }
  #drop(kept: Kept, cause: string, force = false): void {
    if (kept.running) kept.quiet = false;
    if (!kept.valid && !force) return;
    if (kept.valid) { this.counts.dropped++; this.counts.causes[cause] = (this.counts.causes[cause] ?? 0) + 1; }
    kept.valid = false;
    for (const caller of kept.callers) this.#drop(caller, "called line");
  }

  // Reads and writes

  #note(cell: Cell): void {
    const kept = this.#frame?.kept;
    if (!kept?.running) return;
    this.counts.reads++;
    if (kept.cells.has(cell)) return;
    this.counts.linked++;
    kept.cells.add(cell);
    cell.readers.add(kept);
  }
  #tell(cell: Cell | undefined, cause: string): void {
    if (!cell) return;
    this.counts.changes++;
    if (!cell.readers.size) return;
    const start = this.#options.timed ? Date.now() : 0;
    for (const kept of cell.readers) this.#drop(kept, cause);
    if (start) this.counts.ms.tell += Date.now() - start;
  }
  #lastReason = "";
  /** The running line changed something, or read what cannot be followed. */
  #changed(reason: string, kept = this.#frame?.kept): void {
    if (!kept?.quiet) return;
    kept.quiet = false;
    this.#lastReason = reason;
    this.counts.reasons[reason] = (this.counts.reasons[reason] ?? 0) + 1;
  }
  #noteWorld(cell: WorldCell, value: unknown): void {
    if (!this.#frame) return;
    if (cell.stale) { cell.seen = encode(value); cell.stale = false; }
    this.#note(cell);
  }
  #compare(cell: WorldCell, cause: string): void {
    if (cell.stale) return;
    let used = false;
    for (const kept of cell.readers) if (kept.valid) { used = true; break; }
    if (!used) { cell.stale = true; return; }
    this.counts.compared++;
    const now = encode(cell.read());
    if (now === cell.seen) return;
    cell.seen = now;
    this.#tell(cell, cause);
  }

  #cellsOf(id: string): EntityCells {
    let cells = this.#entities.get(id);
    if (!cells) this.#entities.set(id, cells = {world: new Map()});
    return cells;
  }
  readTags(id: string): void { if (this.#frame) this.#note(this.#cellsOf(id).allTags ??= new Cell()); }
  readTag(id: string, tag: string): void {
    if (!this.#frame) return;
    const cells = this.#cellsOf(id), tags = cells.tags ??= new Map<string, Cell>();
    let cell = tags.get(tag);
    if (!cell) tags.set(tag, cell = new Cell());
    this.#note(cell);
  }
  readEntity(id: string, attribute: Attribute): void {
    if (!this.#frame) return;
    const {world} = this.#cellsOf(id);
    let cell = world.get(attribute);
    if (!cell) {
      const find = this.#entityById;
      world.set(attribute, cell = new WorldCell(() => { const entity = find(id); return entity && (attribute === "position" ? `${entity.position} ${entity.dimension}` : entity[attribute]); }));
    }
    if (cell.stale) { cell.seen = encode(cell.read()); cell.stale = false; }
    this.#note(cell);
  }

  #followScores(scores: RuntimeState["scores"]): void {
    const {get, set, trackedHolders} = scores;
    const cellOf = (holder: string, objective: string, make: boolean): Cell | undefined => {
      let holders = this.#scores.get(objective);
      if (!holders) { if (!make) return; this.#scores.set(objective, holders = new Map()); }
      let cell = holders.get(holder);
      if (!cell && make) holders.set(holder, cell = new Cell());
      return cell;
    };
    let inside = false;
    scores.get = (holder, objective) => {
      if (this.#frame && !inside) this.#note(cellOf(holder, objective, true)!);
      return get.call(scores, holder, objective);
    };
    scores.set = (holder, objective, value) => {
      const outer = inside;
      inside = true;
      try {
        const before = get.call(scores, holder, objective), ok = set.call(scores, holder, objective, value);
        // The same value again changes nothing, as long as nobody else changes it.
        if (!ok || before === value) { if (this.#frame) this.#note(cellOf(holder, objective, true)!); return ok; }
        this.#changed("score");
        this.#tell(cellOf(holder, objective, false), "score");
        if (before === undefined) this.#tell(this.#holders, "holders");
        return ok;
      } finally { inside = outer; }
    };
    scores.trackedHolders = () => { if (this.#frame) this.#note(this.#holders); return trackedHolders.call(scores); };
    const board = scores as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const name of ["reset", "removeScore", "addObjective", "removeObjective", "setDisplaySlot", "setDisplayName", "setPlayerName", "setTriggerEnabled"]) {
      const original = board[name]!;
      board[name] = (...args) => {
        this.#changed(name);
        const outer = inside;
        inside = true;
        try {
          const result = original.apply(scores, args);
          if (result === false || result === 0) return result;
          const [holder, objective] = args as [string, string | undefined];
          if (name === "removeScore" || name === "reset" && objective !== undefined) this.#tell(cellOf(holder, objective!, false), "score");
          else if (name === "reset") for (const holders of this.#scores.values()) this.#tell(holders.get(holder), "score");
          if (name === "removeScore" || name === "reset") this.#tell(this.#holders, "holders");
          // Rare, and lines read the lists behind these without a method.
          if (name.endsWith("Objective") || name === "setDisplaySlot") this.#dropAll(name);
          return result;
        } finally { inside = outer; }
      };
    }
    this.#opaque(scores, ["triggers"]);
  }
  /** Reads through these are not followed: a line that uses one runs every time. */
  #opaque(target: object, names: readonly string[]): void {
    for (const name of names) {
      let owner: object = target, found: PropertyDescriptor | undefined;
      while (!(found = Object.getOwnPropertyDescriptor(owner, name))) owner = Object.getPrototypeOf(owner) as object;
      const {get, value} = found;
      Object.defineProperty(target, name, {configurable: true, get: () => { this.#changed(name); return get ? get.call(target) as unknown
        : (...args: unknown[]) => (value as (...args: unknown[]) => unknown).apply(target, args); }});
    }
  }
  #dropAll(cause: string): void { for (const kept of this.#all) this.#drop(kept, cause); }

  #followState(state: RuntimeState): void {
    const {storage, advancements} = state, {get, writable} = storage;
    storage.get = id => {
      const frame = this.#frame;
      if (frame) {
        const use = this.#use(frame.ir);
        this.#noteStorage(id, use);
        if (use.target?.id === id && use.target.op === "remove") (frame.storage ??= []).push(id);
      }
      return get.call(storage, id);
    };
    storage.writable = id => {
      const frame = this.#frame;
      if (!frame) this.#tellStorage(id, [""]);
      else {
        const use = this.#use(frame.ir), stored = use.stores.get(id);
        this.#noteStorage(id, use);
        // A store writes at once, and lines may follow before this one ends.
        if (stored) { this.#changed("storage store"); this.#tellStorage(id, stored); }
        if (use.target?.id === id) (frame.storage ??= []).push(id);
        else if (!stored) { this.#changed("storage"); this.#tellStorage(id, [""]); }
      }
      return writable.call(storage, id);
    };
    const {matches, change, restorePlayer} = advancements;
    const cellOf = (player: string) => { let cell = this.#advancements.get(player); if (!cell) this.#advancements.set(player, cell = new Cell()); return cell; };
    advancements.matches = (player, tests) => { if (this.#frame) this.#note(cellOf(player)); return matches.call(advancements, player, tests); };
    advancements.change = (...args) => {
      const result = change.apply(advancements, args);
      if (result.changed) { this.#changed("advancement"); this.#tell(cellOf(args[0]), "advancement"); }
      else if (this.#frame) this.#note(cellOf(args[0]));
      return result;
    };
    advancements.restorePlayer = (...args) => { this.#tell(cellOf(args[0]), "advancement"); restorePlayer.apply(advancements, args); };
    this.#opaque(advancements, ["progress"]);
    this.#opaque(state.bossbars, ["get", "bars", "add", "remove", "update"]);
    this.#opaque(state.schedule, ["schedule", "clear", "tick"]);
  }
  #use(ir: CommandIR): StorageUse {
    let use = this.#uses.get(ir);
    if (!use) this.#uses.set(ir, use = storageUse(ir));
    return use;
  }
  #noteStorage(id: string, use: StorageUse): void {
    let cells = this.#storage.get(id);
    if (!cells) this.#storage.set(id, cells = new Map());
    for (const key of use.reads.get(id) ?? [""]) {
      let cell = cells.get(key);
      if (!cell) cells.set(key, cell = new Cell());
      this.#note(cell);
    }
  }
  /** `""` stands for the whole storage, as a read and as a write. */
  #tellStorage(id: string, keys: Iterable<string>): void {
    const cells = this.#storage.get(id);
    if (!cells) return;
    for (const key of keys) {
      if (key === "") { for (const cell of cells.values()) this.#tell(cell, "storage"); return; }
      this.#tell(cells.get(key), "storage");
    }
    this.#tell(cells.get(""), "storage");
  }
  /** A `data` command of the line has ended. Those that replace, merge or remove say when they changed nothing. */
  #storageWritten({ir, kept}: Frame, outcome: Outcome): void {
    const {target} = this.#use(ir);
    if (!target) return;
    if (!outcome.success && (target.op === "set" || target.op === "remove" || target.op === "merge") && (outcome.error === "nothing changed" || outcome.error === "source path missing")) return;
    this.#changed("storage", kept);
    this.#tellStorage(target.id, target.keys);
  }

  // The world

  #followHost(host: Record<string, unknown>): void {
    const {entities, entityById, takeRewards} = host as unknown as Required<Pick<ExecutionHost, "entities" | "entityById" | "takeRewards">>;
    host.entities = (hint?: EntityHint) => {
      const found = entities(hint);
      if (!this.#frame) return found;
      this.#note(this.#query(hint));
      return found.map(entity => new Followed(entity, this, hint));
    };
    host.entityById = (id: string) => {
      const found = entityById(id);
      if (!this.#frame) return found;
      this.#note(this.#cellsOf(id).exists ??= new Cell());
      return found && new Followed(found, this);
    };
    host.takeRewards = () => {
      const rewards = takeRewards();
      if (rewards.length) this.#changed("rewards");
      return rewards;
    };
    for (const [name, value] of Object.entries(host)) {
      if (typeof value !== "function" || ignored.has(name) || name === "entities" || name === "entityById") continue;
      const run = value as (...args: unknown[]) => unknown;
      const reads = entityReads.has(name) ? FIELDS : blockReads.has(name) ? BLOCKS : otherReads.has(name) ? OTHER : 0;
      host[name] = reads ? this.#reading(name, reads, run) : this.#writer(name, run);
    }
  }

  #reading(name: string, group: number, run: (...args: unknown[]) => unknown): (...args: unknown[]) => unknown {
    const states = name === "readBlockCandidates" || name === "readBlock";
    return (...args) => {
      const value = run(...args);
      if (!this.#frame) return value;
      const id = String(args[0]);
      if (name === "readEntityField" && args[1] === "Tags") { this.readTags(id); return value; }
      const cells = group === FIELDS ? this.#cellsOf(id).world : group === BLOCKS ? this.#blocks : this.#others;
      const key = name === "matchBlock" ? `${id} ${String(args[1])} ${this.#predicate(args[2] as object)}`
        : name === "readEntityField" ? `field ${String(args[1])}` : `${name} ${String(encode(args))}`;
      let cell = cells.get(key);
      if (!cell) cells.set(key, cell = new WorldCell(() => states ? blockStates(run(...args)) : run(...args), name === "readEntityField" && args[1] === "data" && this.#known.get(id)?.type === "minecraft:marker"));
      this.#noteWorld(cell, states ? blockStates(value) : value);
      if (!states || !value || "error" in (value as object)) return value;
      // The NBT of a state is read when it is asked for, after the comparison above could see it.
      const follow = (block: {nbt?: unknown}) => Object.create(block, {nbt: {get: () => { const {nbt} = block; if (nbt !== undefined) this.#changed("block nbt"); return nbt; }}}) as object;
      return Array.isArray(value) ? value.map(follow) : follow(value);
    };
  }
  #predicate(predicate: object): number {
    let number = this.#predicates.get(predicate);
    if (number === undefined) this.#predicates.set(predicate, number = ++this.#predicateCount);
    return number;
  }

  #writer(name: string, run: (...args: unknown[]) => unknown): (...args: unknown[]) => unknown {
    return (...args) => {
      this.#selected = undefined;
      this.#writing++;
      let result: unknown, done = false;
      try { result = run(...args); done = true; }
      finally {
        this.#writing--;
        if (!done) { this.#changed(name); this.#dirty = ALL; }
        else if (name === "runNative") this.#ranNative(args, result as Outcome | undefined);
        else { this.#changed(name); this.#dirty |= effects[name] ?? ALL; this.#wrote(name, args, result as {success?: boolean; entity?: string} | undefined); }
      }
      // A bound store writes later.
      return typeof result !== "function" ? result : (...later: unknown[]) => {
        try { return (result as (...args: unknown[]) => unknown)(...later); } finally { this.#changed(name); this.#dirty |= BLOCKS | ENTITIES; }
      };
    };
  }
  #ranNative(args: readonly unknown[], result: Outcome | undefined): void {
    const [command, context] = args as [NonNullable<CommandIR["command"]>, ExecutionContext], {name, nodes} = command;
    const selected = this.#selected;
    this.#selected = undefined;
    if (selected === "unchanged") return;
    this.#changed(name);
    if (selected === "retagged" || passing.test(name) || name === "gamerule" && nodes.length < 2) return;
    // Bedrock counted no target.
    const nothing = result?.success === false && result.error === NATIVE_FAILED;
    if (nothing && /^(?:tag|kill|effect|tp|teleport)$/.test(name)) return;
    if (name === "tag") this.#dirty |= ENTITIES | TAGS;
    else if (name === "kill") this.#dirty |= ENTITIES | PLACE | FIELDS;
    else if (name === "tp" || name === "teleport") {
      const targets = nodes.find(node => node.name === "targets")?.value;
      const alone = context.executor !== undefined && (!targets || targets.kind === "selector" && targets.selector.variable === "s");
      if (alone) this.#moved(context.executor!); else this.#dirty |= ENTITIES | PLACE | FIELDS;
    } else if (/^(?:setblock|fill|clone|place)$/.test(name)) this.#dirty |= BLOCKS | ENTITIES;
    else this.#dirty = ALL;
  }
  /** One entity moved, with what rides it. */
  #moved(id: string): void {
    const known = this.#known.get(id);
    if (!known || /_display$/.test(known.type)) this.#dirty |= ENTITIES | PLACE | FIELDS;
    else { this.#doubtful.add(id); if (this.#entityById(id)?.dimension !== known.dimension) this.#dirty |= ENTITIES; }
  }
  #wrote(name: string, args: readonly unknown[], result: {success?: boolean; entity?: string} | undefined): void {
    const id = String(args[0]);
    if (name.startsWith("summon")) {
      const entity = result?.entity === undefined ? undefined : this.#entityById(result.entity);
      if (entity && inert.test(entity.type) && args[5] === undefined) this.#add(entity);
      else this.#dirty |= ENTITIES | PLACE | FIELDS;
    } else if (name === "writeEntityFields") {
      const fields = Object.entries(args[1] as object).flatMap(([key, value]) => value === undefined ? [] : [key]);
      this.#doubtful.add(id);
      if (fields.some(key => key !== "data" && key !== "name" && key !== "display" && key !== "interactionFields")) this.#dirty = ALL;
    } else if (name === "writeEntityTransform") this.#moved(id);
    else if (name === "settleTeleport") {
      const type = this.#known.get(id)?.type;
      if (type === undefined || /painting|frame/.test(type)) this.#dirty = ALL; else this.#doubtful.add(id);
    }
  }
  unchanged(): void { this.#selected = "unchanged"; }
  retagged(tag: string, add: boolean, ids: readonly string[]): void {
    this.#selected = "retagged";
    for (const id of ids) {
      const known = this.#known.get(id);
      if (!known) { this.#dirty |= ENTITIES | TAGS; continue; }
      if (known.tags.includes(tag) === add) continue;
      known.tags = add ? [...known.tags, tag] : known.tags.filter(other => other !== tag);
      this.#tagChanged(id, known, tag);
    }
  }
  #tagChanged(id: string, known: Known, tag: string): void {
    const cells = this.#entities.get(id);
    this.#tell(cells?.allTags, "tag");
    this.#tell(cells?.tags?.get(tag), "tag");
    for (const query of this.#queries.values()) {
      if (query.readers.size && (query.tags.includes(tag) || query.without.includes(tag)) && query.matches(known, tag)) this.#tell(query, "list");
    }
  }

  #query(hint: EntityHint | undefined): QueryCell {
    const key = hint ? `${hint.playersOnly} ${hint.type} ${hint.tags.join("\n")}\r${hint.without?.join("\n")}` : "";
    let cell = this.#queries.get(key);
    if (!cell) this.#queries.set(key, cell = new QueryCell(hint));
    return cell;
  }
  #add(entity: RuntimeEntity): void {
    const {id} = entity, known: Known = {type: entity.type, tags: [...entity.tags], dimension: entity.dimension, seen: this.#stamp};
    this.#known.set(id, known);
    this.#listChanged(known);
    this.#tell(this.#entities.get(id)?.exists, "entity");
  }
  #listChanged(known: Known): void {
    if (!inert.test(known.type)) this.#dirty |= BLOCKS;
    for (const query of this.#queries.values()) if (query.readers.size && query.matches(known)) this.#tell(query, "list");
  }
  #remove(id: string, known: Known): void {
    this.#known.delete(id);
    this.#listChanged(known);
    const cells = this.#entities.get(id);
    if (cells) {
      this.#entities.delete(id);
      for (const cell of [cells.exists, cells.allTags, ...cells.tags?.values() ?? [], ...cells.world.values()]) if (cell) {
        this.#tell(cell, "entity");
        for (const kept of cell.readers) kept.cells.delete(cell);
      }
    }
    for (const kept of this.#byExecutor.get(id) ?? []) if (!kept.running) this.#forget(kept);
    this.#byExecutor.delete(id);
  }

  /** Compare what may have changed with what the kept lines saw. */
  #settle(): void {
    const start = this.#options.timed ? Date.now() : 0, first = this.#first;
    const dirty = this.#dirty;
    this.#dirty = 0;
    this.#first = false;
    this.counts.settles++;
    if (dirty & ENTITIES) this.#compareEntities((dirty & TAGS) !== 0);
    if (dirty & (PLACE | FIELDS)) for (const cells of this.#entities.values()) this.#compareAll(cells.world, first, "entity attribute");
    else for (const id of this.#doubtful) { const cells = this.#entities.get(id); if (cells) this.#compareAll(cells.world, false, "entity attribute"); }
    this.#doubtful.clear();
    // Entities that came or went can have changed blocks.
    if ((dirty | this.#dirty) & BLOCKS) this.#compareAll(this.#blocks, first, "block");
    if (dirty & OTHER) this.#compareAll(this.#others, first, "other");
    this.#dirty = 0;
    if (start) this.counts.ms[first ? "start" : "settle"] += Date.now() - start;
  }
  #compareAll(cells: Map<string, WorldCell>, first: boolean, cause: string): void {
    for (const [key, cell] of cells) {
      if (!cell.readers.size) cells.delete(key);
      else if (!first || !cell.own) this.#compare(cell, cause);
    }
  }
  #compareEntities(tags: boolean): void {
    this.counts.listings++;
    const stamp = ++this.#stamp, list = this.#options.list();
    for (const entity of list) {
      const {id} = entity, known = this.#known.get(id);
      if (!known) { this.#add(entity); continue; }
      known.seen = stamp;
      if (known.dimension !== entity.dimension) { this.#remove(id, known); this.#add(entity); continue; }
      if (!tags) continue;
      const now = entity.tags, before = known.tags;
      if (now.length === before.length && now.every((tag, i) => tag === before[i])) continue;
      known.tags = [...now];
      for (const tag of new Set([...before, ...now])) if (before.includes(tag) !== now.includes(tag)) this.#tagChanged(id, known, tag);
    }
    if (this.#known.size !== list.length) for (const [id, known] of this.#known) if (known.seen !== stamp) this.#remove(id, known);
  }

  /** The counts, with those of what is kept now. */
  result(): SkipCounts {
    let valid = 0, links = 0;
    const cells = new Set<Cell>();
    for (const kept of this.#all) { if (kept.valid) valid++; links += kept.cells.size; for (const cell of kept.cells) cells.add(cell); }
    return {...this.counts, kept: this.#all.size, valid, cells: cells.size, links};
  }
}
