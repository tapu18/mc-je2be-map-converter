import type { CommandIR, ExecutionContext, ExecutionHost, RuntimeEntity, RuntimeState } from "@je2be/core/host";
import type { UnchangedLines } from "../../../bridge/src/probe-contract.ts";
import type { RuntimeSession } from "../main.js";
import { encodeNbt } from "./snapshot.ts";

// How many function lines read the same state as in the previous tick (#1518). Nothing is skipped: every line runs, and
// what it read, returned and wrote is compared with the same line in the same context one tick before. The line borders
// come from `packages/bridge/src/line-hooks.ts`, which edits the copy of the runtime in the measured world.
//
// Three answers to "the same state":
// - strict: every value the line looked at, also of the entities that a selector then left out
// - loose: the entities a selector gave, not how it found them. Knowing that without running the selector needs an index
//   that follows every change, so this is an upper bound.
// - kept: strict, and nothing that the line read was written since it last ran. A tag that is added and removed again in
//   every tick gives equal values, but whoever follows the changes sees two.

type Core = {
  selectRuntimeEntities(state: RuntimeState, context: ExecutionContext, target: unknown): RuntimeEntity[] | {success: false; error: string};
  getNbtPath(root: unknown, path: unknown): unknown[];
};
type Result = {success?: boolean; result?: number; error?: string; status?: string};
const CORE = 0, READ = 1, WRITE = 2;
/** The class of a line that could be left out: it read the same, returned the same and changed nothing. */
const quietLabel = "same none";
/** What a line did to the world: nothing that changed it, a change, or something seen once each time (a sound, a new entity). */
type Effect = "none" | "write" | "once";

/** Counts what the core looks at. The values stay with the wrapped entity, which reads each one once. */
class Seen implements RuntimeEntity {
  readonly entity: RuntimeEntity;
  /** Attributes used since the last note, as bits in the order of `attributes`. */
  used = 0;
  constructor(entity: RuntimeEntity) { this.entity = entity; }
  get id() { return this.entity.id; }
  get dimension() { return this.entity.dimension; }
  get type() { this.used |= 1; return this.entity.type; }
  get tags() { this.used |= 2; return this.entity.tags; }
  get position() { this.used |= 4; return this.entity.position; }
  get rotation() { this.used |= 8; return this.entity.rotation; }
  get eyeHeight() { this.used |= 16; return this.entity.eyeHeight; }
  get boundingBox() { this.used |= 32; return this.entity.boundingBox!; }
  get name() { this.used |= 64; return this.entity.name; }
  get gamemode() { this.used |= 128; return this.entity.gamemode; }
  get level() { this.used |= 256; return this.entity.level; }
}
const attributes = ["type", "tags", "position", "rotation", "eyeHeight", "boundingBox", "name", "gamemode", "level"] as const;

interface Line { positional: boolean; tags: ReadonlySet<string> | undefined; storage: Map<string, unknown[]> }
interface Frame {
  key: string; fn: string; number: number; line: Line; ir: CommandIR; ms: [number, number, number];
  strict: string[]; loose: string[]; writes: string[]; seen: Seen[];
  /** What a write must touch to change something the line read. Of the names in one entry, all must be touched. */
  uses: Set<string>;
  /** Scores read, written down when the line ends: this happens inside the time of the line. */
  scores: [holder: string, objective: string, value: number | undefined, strictOnly: boolean][];
  effect: Effect; random: boolean;
  /** Storage that the line may write: its text before. */
  before: Map<string, string>;
  quiet: [strict: boolean, loose: boolean, kept: boolean];
  /** Time of the unchanged calls below this line that no unchanged line above them covers. */
  below: [strict: number, loose: number, kept: number];
}
interface Past { strict: string[]; loose: string[]; outcome: string; at: number }
/** The levels of `UnchangedLines`. "kept" is a strict "same none" line for which nothing it read was written since it last ran. */
const levels = ["strict", "loose", "kept"] as const;

const text = (value: unknown): string => JSON.stringify(value, encodeNbt) ?? "undefined";
const positionalWords = /[~^]|distance=|\bd?[xyz]=|sort=(?:nearest|furthest)|@[pn]\b|\bfacing\b|\bpredicate\b|predicate=/;

/** Whether a line uses the position that its caller gives it. After `at @…` the position is an entity's, which is recorded. */
export function usesPosition(source: string): boolean {
  const at = /(?:^| )at @/.exec(source);
  return positionalWords.test(at ? source.slice(0, at.index) : source);
}

/** The tags that the selectors of a line name; undefined when something else may look at every tag. */
export function namedTags(source: string): ReadonlySet<string> | undefined {
  if (/predicate|nbt=|Tags|tag=!?[,\]]/.test(source)) return undefined;
  return new Set([...source.matchAll(/tag=\s*!?\s*"?([^,\]\s"]+)/g)].map(match => match[1]!));
}

type Node = {name?: string; value?: {kind: string; id?: string; path?: unknown}};
/** The paths of each storage that a line names; an empty path list means all of it. */
function storagePaths(ir: CommandIR): Map<string, unknown[]> {
  const found = new Map<string, unknown[]>();
  const walk = (nodes: readonly Node[]) => {
    let id: string | undefined;
    for (const [i, {value}] of nodes.entries()) {
      if (value?.kind === "resource" && nodes[i - 1]?.name === "storage") { id = value.id!; if (!found.has(id)) found.set(id, []); }
      else if (value?.kind === "nbtPath" && id !== undefined) { found.get(id)!.push(value.path); id = undefined; }
    }
  };
  for (let line: CommandIR | undefined = ir; line; line = line.command?.run) {
    for (const step of line.context) walk(step.nodes as readonly Node[]);
    if (line.command) walk(line.command.nodes as readonly Node[]);
  }
  return found;
}

/** Commands whose effect is over at once, so that leaving one out is seen. */
const onceCommands = /^(?:particle|playsound|stopsound|say|tellraw|titleraw|title|summon|give|loot|damage|me|msg|tell|w)$/;
const hostReads = /^(?:entityPredicateFlag|lookedAtEntity|isBlockLoaded|relatedEntities|entityMotion|entityUuid|hasNativeBlockCondition|matchBlock|worldSpawn|isLoaded|heightmapY|worldTime|gameRule|read[A-Z]\w*)$/;
const ignored = new Set(["executionCharged", "functionStarted", "takeRewards", "diagnostic", "unsupportedLine"]);

const terminal = (ir: CommandIR): NonNullable<CommandIR["command"]> | undefined => {
  let command = ir.command;
  while (command?.name === "return" && command.run) command = command.run.command;
  return command;
};

export interface LineTracer {
  start(now: number): void;
  end(): void;
  result(): UnchangedLines;
}

/**
 * Recording what a line reads costs more than the line, and some of that cost cannot be told from the line's own time. So
 * after `traced` ticks the recording stops, and the following ticks only take the time of each line. The result shares
 * that time among the classes that the same line had while it was recorded.
 */
export function lineTracer(session: RuntimeSession, traced: number): LineTracer {
  const {state} = session, host = state.host as unknown as Record<string, unknown>;
  const core = (globalThis as unknown as {je2beCore?: Core}).je2beCore;
  if (!core) throw Error("the runtime has no line hooks (packages/bridge/src/line-hooks.ts)");
  const caches = session as unknown as {roster: {changes: number}; blockReads: {changes: number}};
  const lines = new WeakMap<CommandIR, Line>();
  let past = new Map<string, Past>(), now = new Map<string, Past>(), occurrences = new Map<string, number>();
  let active = false, inHost = false, probing = false, selecting = 0, part = CORE, mark = 0, ticks = 0, counting = false;
  let probeMs = 0;
  const root: Frame = frame("", "", 0, {positional: false, tags: undefined, storage: new Map()}, {source: "", context: []});
  let current = root;
  /** The class of the line that ended last, and its caller. */
  let last: {labels: string[]; caller: Frame} | undefined;
  const stack: Frame[] = [];
  const seenLines = new Map<string, {count: number; classes: Record<string, number>[]; tree: number[]}>();
  let timing = false;
  const timed = new Map<string, [count: number, ms: number]>(), timedStack: string[] = [], timedTicks: number[] = [];
  let timedLine = "", timedStart = 0;
  const lapTimed = () => {
    const at = Date.now();
    let entry = timed.get(timedLine);
    if (!entry) timed.set(timedLine, entry = [0, 0]);
    entry[1] += at - mark;
    mark = at;
    return entry;
  };
  const totals: Omit<UnchangedLines, "timed"> = {ticks: 0, lines: 0, probeMs: 0, outside: [0, 0, 0], strict: {}, loose: {}, kept: {}, subtree: [0, 0, 0], touchedBy: {}, changedBy: {}, diverged: {}, commands: {}, functions: {}, reads: {}};
  const distinct = new Map<string, Set<string>>();
  /** When each name was last touched, in ended lines and writes since the start. */
  const touched = new Map<string, number>();
  let clock = 0;
  const touch = (...names: string[]) => { clock++; for (const name of names) touched.set(name, clock); };
  const joined = (names: readonly string[]) => names.join("\x1f");
  /** An entity came or went: the lists of its tags and its type changed. */
  const touchEntity = (entity: RuntimeEntity | undefined) => { if (entity) touch("list", `entity ${entity.id}`, `list ${entity.type}`, ...entity.tags.map(tag => `list #${tag}`)); };

  function frame(key: string, fn: string, number: number, line: Line, ir: CommandIR): Frame {
    return {key, fn, number, line, ir, ms: [0, 0, 0], strict: [], loose: [], writes: [], seen: [], scores: [], uses: new Set(), effect: "none", random: false, before: new Map(), quiet: [true, true, true], below: [0, 0, 0]};
  }
  const lap = () => { const at = Date.now(); current.ms[part as 0] += at - mark; mark = at; };
  /** Run what belongs to the measurement, outside the time of the line. */
  function aside<T>(run: () => T): T {
    if (probing) return run();
    lap();
    probing = true;
    try { return run(); }
    finally {
      probing = false;
      const at = Date.now();
      probeMs += at - mark;
      mark = at;
    }
  }
  /** Read without filling or using what the runtime keeps within a tick. */
  function uncached<T>(run: () => T): T {
    caches.roster.changes++; caches.blockReads.changes++;
    try { return run(); } finally { caches.roster.changes--; caches.blockReads.changes--; }
  }
  function note(kind: string, id: string, value: string, strictOnly = selecting > 0): void {
    const entry = `${kind}\x1f${id}\x1f${value}`;
    current.strict.push(entry);
    uses(kind, id);
    if (!strictOnly) current.loose.push(entry);
    if (!counting) return;
    let ids = distinct.get(kind);
    if (!ids) distinct.set(kind, ids = new Set());
    ids.add(id);
  }
  /** What must be touched for this read to give another value. What Bedrock changes by itself shows as another value. */
  function uses(kind: string, id: string): void {
    const {uses, line} = current;
    if (kind === "entity list") {
      const [hint] = JSON.parse(id) as [{tags: string[]; type?: string}?];
      const names = [...hint?.tags.map(tag => `list #${tag}`) ?? [], ...hint?.type === undefined ? [] : [`list ${hint.type}`]];
      uses.add(names.length ? joined(names) : "list");
    } else if (kind === "entity tags") {
      if (line.tags) for (const tag of line.tags) uses.add(`tag ${id} ${tag}`); else uses.add(`tags ${id}`);
    } else if (kind === "entity position" || kind === "entity rotation") uses.add(`place ${id}`);
    else if (kind === "score" || kind === "storage") uses.add(`${kind} ${id}`);
    else if (kind === "readEntityField" || kind === "readEntityItemNbt" || kind === "readDisplayNbt") uses.add(`fields ${(JSON.parse(id) as [string])[0]}`);
    else if (kind === "matchBlock" || kind === "readBlockCandidates" || kind === "readBlock") uses.add("blocks");
    else if (kind === "readBlockNbt") { uses.add("blocks"); uses.add(`block ${text((JSON.parse(id) as unknown[]).slice(0, 2))}`); }
    else if (kind === "score holders") uses.add("holders");
  }
  /** The first thing that the line read and that was written after `at`. */
  function writtenSince(names: ReadonlySet<string>, at: number): string | undefined {
    if ((touched.get("anything") ?? 0) > at) return "anything";
    for (const entry of names) if (entry.split("\x1f").every(name => (touched.get(name) ?? 0) > at)) return entry;
    return undefined;
  }
  function effect(kind: Effect): void {
    if (kind === "once" || current.effect === "none") current.effect = kind;
  }
  function wrote(what: string, changed: boolean, kind: Effect = "write"): void {
    current.writes.push(what);
    if (changed) effect(kind);
  }
  /** Note the attributes used of the entities that the line has looked at. */
  function noteSeen(): void {
    for (const seen of current.seen) {
      if (!seen.used) continue;
      for (const [bit, name] of attributes.entries()) if (seen.used & 1 << bit) {
        let value: unknown;
        try { value = seen.entity[name]; } catch (error) { value = String(error); }
        if (name === "tags" && current.line.tags) value = (value as string[]).filter(tag => current.line.tags!.has(tag)).sort();
        note(`entity ${name}`, seen.id, text(value));
      }
      seen.used = 0;
    }
  }
  const storageText = (frame: Frame, id: string): string => {
    const value = state.storage.values.get(id), paths = frame.line.storage.get(id);
    if (!value) return "-";
    return paths?.length ? text(paths.map(path => core!.getNbtPath(value, path))) : text(value);
  };

  function select(run: () => RuntimeEntity[] | Result): RuntimeEntity[] | Result {
    if (!active || selecting) return run();
    if (probing) { selecting++; try { return run(); } finally { selecting--; } }
    aside(noteSeen);
    const from = current.seen.length;
    selecting++;
    try {
      const found = run();
      aside(() => {
        noteSeen();
        current.seen.length = from;
        const ids = Array.isArray(found) ? found.map(entity => entity.id) : [text(found)];
        current.loose.push(`selection\x1f\x1f${ids.join(" ")}`);
        if (Array.isArray(found)) current.seen.push(...found as Seen[]);
      });
      return found;
    } finally { selecting--; }
  }

  function enter(name: string, number: number, ir: CommandIR, context: ExecutionContext): void {
    if (timing) {
      lapTimed();
      timedStack.push(timedLine);
      timedLine = `${name}:${number}`;
      return;
    }
    if (!active) return;
    aside(() => {
      let line = lines.get(ir);
      if (!line) lines.set(ir, line = {positional: usesPosition(ir.source), tags: namedTags(ir.source), storage: storagePaths(ir)});
      const place = line.positional ? text([context.position, context.rotation, context.anchor]) : "";
      const base = `${name}:${number}\n${ir.source}\n${context.executor} ${context.dimension} ${place}`;
      const nth = (occurrences.get(base) ?? 0) + 1;
      occurrences.set(base, nth);
      stack.push(current);
      current = frame(`${base}\n${nth}`, name, number, line, ir);
    });
    part = CORE;
  }

  function add(table: Record<string, number[]>, key: string, ms: readonly number[]): void {
    const entry = table[key] ??= [0, 0, 0, 0];
    entry[0]!++;
    for (let i = 0; i < 3; i++) entry[i + 1]! += ms[i]!;
  }

  function leave(result: Result): void {
    if (timing) {
      lapTimed()[0]++;
      timedLine = timedStack.pop()!;
      return;
    }
    if (!active || !stack.length) return;
    aside(() => {
      noteSeen();
      const done = current, command = terminal(done.ir);
      for (const [holder, objective, value, strictOnly] of done.scores) note("score", `${objective}/${holder}`, String(value), strictOnly);
      for (const [id, before] of done.before) {
        const after = storageText(done, id);
        wrote(`storage ${id} ${after}`, after !== before);
        if (after !== before) touch(`storage ${id}`);
      }
      const name = command?.name ?? "execute";
      // Runtime state without its own hook: taken as changed whenever the command succeeds.
      if (result.success && (name === "schedule" || name === "bossbar" || name === "advancement" && command!.nodes[0]?.name !== "test")) wrote(name, true);
      if (name === "random") done.random = true;
      if (name === "time") note("time", "query", text(result));
      const outcome = text([result.success, result.result, result.error, result.status, done.writes]);
      const before = past.get(done.key);
      now.set(done.key, {strict: done.strict, loose: done.loose, outcome, at: ++clock});
      current = stack.pop()!;
      const same = (a: string[], b: string[]) => a.length === b.length && a.every((entry, i) => entry === b[i]);
      const place = `${done.fn}:${done.number}`;
      let known = seenLines.get(place);
      if (counting && !known) seenLines.set(place, known = {count: 0, classes: [{}, {}, {}], tree: [0, 0, 0]});
      if (counting) known!.count++;
      const ms = done.ms, own = ms[0] + ms[1] + ms[2], labels: string[] = [];
      for (const [index, level] of levels.entries()) {
        const values = level === "loose" ? "loose" : "strict";
        const status = !before ? "new" : !same(before[values], done[values]) ? "changed" : before.outcome !== outcome ? "diverged" : "same";
        let label = status === "same" ? `same ${done.random ? "random" : done.effect}` : status;
        if (level === "kept" && label === quietLabel) {
          const written = writtenSince(done.uses, before!.at);
          if (written !== undefined) {
            label = "touched";
            if (counting) add(totals.touchedBy, written.split(/[ \x1f]/)[0]!, ms);
          }
        }
        labels.push(label);
        if (counting) {
          add(totals[level], label, ms);
          known!.classes[index]![label] = (known!.classes[index]![label] ?? 0) + 1;
          if (status === "diverged" && level !== "kept") add(totals.diverged, `${level} ${done.random ? "random" : name}`, ms);
          if (status === "changed" && level !== "kept") {
            const old = before![values], next = done[values], first = next.findIndex((entry, i) => entry !== old[i]);
            const entry = first < 0 ? old[next.length]! : next[first]!;
            add(totals.changedBy, `${level} ${entry.slice(0, entry.indexOf("\x1f"))}`, ms);
          }
          if (index === 0) add(totals.commands, `${name} ${label}`, ms);
          if (level !== "loose") add(totals.functions, `${level} ${done.fn} ${label}`, ms);
        }
        const all = done.quiet[index]! && label === quietLabel;
        if (all && counting) known!.tree[index]!++;
        if (all) current.below[index]! += own + done.below[index]!;
        else {
          current.quiet[index] = false;
          if (counting) totals.subtree[index]! += done.below[index]!;
        }
      }
      last = {labels, caller: current};
      if (counting) totals.lines++;
    });
    part = CORE;
  }

  // Scores: `change` and `operation` call `get` and `set` of the instance.
  const {scores} = state;
  let muted = false;
  const plain = {get: scores.get, set: scores.set, trackedHolders: scores.trackedHolders, matches: state.advancements.matches, storageGet: state.storage.get, writable: state.storage.writable};
  scores.get = function (holder, objective) {
    const value = plain.get.call(scores, holder, objective);
    if (active && !muted) current.scores.push([holder, objective, value, selecting > 0]);
    return value;
  };
  scores.set = function (holder, objective, value) {
    if (!active) return plain.set.call(scores, holder, objective, value);
    muted = true;
    try {
      const before = plain.get.call(scores, holder, objective), ok = plain.set.call(scores, holder, objective, value);
      aside(() => wrote(`score ${objective}/${holder} ${value}`, ok && before !== value));
      if (ok && before !== value) touch(`score ${objective}/${holder}`, "holders");
      return ok;
    } finally { muted = false; }
  };
  scores.trackedHolders = function () {
    const holders = plain.trackedHolders.call(scores);
    if (active) note("score holders", "*", holders.join(" "));
    return holders;
  };
  const board = scores as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const name of ["reset", "removeScore", "addObjective", "removeObjective", "setDisplaySlot", "setDisplayName", "setPlayerName", "setTriggerEnabled"]) {
    const original = board[name]!;
    board[name] = (...args) => {
      const outer = muted;
      muted = true;
      try {
        const result = original.apply(scores, args);
        const changed = result !== false && result !== 0;
        if (active) wrote(`${name} ${text(args)}`, changed);
        if (active && changed) {
          if (name === "reset" && args.length > 1 && args[1] !== undefined) touch(`score ${String(args[1])}/${String(args[0])}`, "holders");
          else if (name === "reset" || name.endsWith("Objective")) touch("anything");
        }
        return result;
      } finally { muted = outer; }
    };
  }
  state.advancements.matches = function (...args) {
    const matched = plain.matches.apply(state.advancements, args);
    if (active) note("advancement", text(args), String(matched));
    return matched;
  };
  state.storage.get = function (id) {
    if (active && !probing) aside(() => {
      const value = storageText(current, id), command = terminal(current.ir);
      note("storage", id, value);
      if (command?.name === "data" && command.nodes[0]?.name === "remove" && !current.before.has(id)) current.before.set(id, value);
    });
    return plain.storageGet.call(state.storage, id);
  };
  state.storage.writable = function (id) {
    if (active && !probing && !current.before.has(id)) aside(() => {
      const value = storageText(current, id);
      note("storage", id, value);
      current.before.set(id, value);
    });
    return plain.writable.call(state.storage, id);
  };

  /** What a delegated command selects, and for `tag` and `tp` what it would change of that. */
  function targets(command: NonNullable<CommandIR["command"]>, context: ExecutionContext): {ids: string[]; places: string; gone: RuntimeEntity[]; tag: string | undefined} {
    const ids: string[] = [], gone: RuntimeEntity[] = [], tag = command.name === "tag" ? (command.nodes.at(-1)?.value as {value?: string} | undefined)?.value : undefined;
    uncached(() => {
      for (const {value} of command.nodes) {
        if (value?.kind !== "selector") continue;
        noteSeen();
        const from = current.seen.length;
        const found = select(() => core!.selectRuntimeEntities(state, context, value));
        selecting++;
        noteSeen();
        selecting--;
        current.seen.length = from;
        const chosen = Array.isArray(found) ? found : [];
        current.loose.push(`selection\x1f\x1f${Array.isArray(found) ? chosen.map(entity => entity.id).join(" ") : text(found)}`);
        ids.push(...chosen.map(entity => entity.id));
        if (command.name === "kill") for (const entity of chosen) gone.push({id: entity.id, type: (entity as Seen).entity.type, tags: (entity as Seen).entity.tags} as RuntimeEntity);
        if (tag !== undefined) for (const entity of chosen) note("entity tags", entity.id, String((entity as Seen).entity.tags.includes(tag)));
      }
    });
    return {ids, gone, tag, places: command.name === "tp" || command.name === "teleport" ? places([...ids, ...context.executor === undefined ? [] : [context.executor]]) : ""};
  }
  const entityById = host.entityById as NonNullable<ExecutionHost["entityById"]>;
  const places = (ids: readonly string[]) => text(uncached(() => ids.map(id => { const entity = entityById(id); return entity && [entity.position, entity.rotation, entity.dimension]; })));

  function native(run: (...args: unknown[]) => unknown, args: unknown[]): unknown {
    const [command, context, source] = args as [NonNullable<CommandIR["command"]>, ExecutionContext, string];
    const query = command.name === "gamerule" && command.nodes.length < 2;
    const {ids, places: before, gone, tag} = aside(() => {
      const target = targets(command, context);
      if (target.places) note("entity position", target.ids.join(" "), target.places, false);
      return target;
    });
    const result = within(query ? READ : WRITE, () => run.apply(host, args)) as Result | undefined;
    aside(() => {
      const label = `${command.name} ${source.length} ${ids.join(" ")} ${text(result)}`;
      if (query) { note("gamerule", source, text(result)); return; }
      const changed = result?.success !== false && !(before && places([...ids, ...context.executor === undefined ? [] : [context.executor]]) === before);
      if (changed) touchNative(command, ids, context, gone, tag);
      wrote(label, changed, onceCommands.test(command.name) ? "once" : "write");
    });
    return result;
  }
  const blockCommands = /^(?:setblock|fill|clone|place)$/;
  function touchNative(command: NonNullable<CommandIR["command"]>, ids: readonly string[], context: ExecutionContext, gone: readonly RuntimeEntity[], tag: string | undefined): void {
    if (command.name === "tag") touch(...tag === undefined ? ["anything"] : [`list #${tag}`, ...ids.flatMap(id => [`tag ${id} ${tag}`, `tags ${id}`])]);
    else if (command.name === "kill") for (const entity of gone.length ? gone : [context.executor === undefined ? undefined : entityById(context.executor)]) touchEntity(entity);
    else if (command.name === "tp" || command.name === "teleport") touch(...[...ids, context.executor].map(id => `place ${id}`));
    else if (blockCommands.test(command.name)) touch("blocks");
    else if (!onceCommands.test(command.name) && command.name !== "effect") touch("anything");
  }
  /** What a host operation other than `runNative` wrote. */
  function touchHost(name: string, args: readonly unknown[], result: Result & {entity?: string} | undefined): void {
    if (name.startsWith("summon")) touchEntity(result?.entity === undefined ? undefined : uncached(() => entityById(result.entity!)));
    else if (name === "writeEntityFields" || name === "writeEntityItemNbt") touch(`fields ${String(args[0])}`, ...(args[1] as {tags?: unknown}).tags === undefined ? [] : ["anything"]);
    else if (name === "writeEntityTransform") touch(`place ${String(args[0])}`);
    else if (name === "editBlockNbt" || name === "blockNbtStore") touch(`block ${text(args.slice(0, 2))}`);
    else if (name === "settleTeleport" || name === "spectate" || name === "broadcast" || name === "writeExperience" || name === "writeEntityAttribute") return;
    else if (name === "placeSign" || name === "placeContainer" || name === "placeLectern" || name === "writeBlock") touch("blocks");
    else touch("anything");
  }
  function within<T>(next: number, run: () => T): T {
    lap();
    const outer = part;
    part = next; inHost = true;
    try { return run(); } finally { lap(); part = outer; inHost = false; }
  }

  for (const [name, value] of Object.entries(host)) {
    if (typeof value !== "function" || ignored.has(name)) continue;
    const run = value as (...args: unknown[]) => unknown;
    host[name] = (...args: unknown[]) => {
      if (!active || inHost) return run.apply(host, args);
      if (name === "functionFailure") return failure(() => run.apply(host, args));
      if (name === "entities" || name === "entityById") {
        const found = probing ? run.apply(host, args) : within(READ, () => run.apply(host, args));
        return aside(() => {
          const wrapped = (name === "entities" ? found as RuntimeEntity[] : found ? [found as RuntimeEntity] : []).map(entity => new Seen(entity));
          note(name === "entities" ? "entity list" : "entity", text(args), wrapped.map(seen => seen.id).join(" "));
          for (const seen of wrapped) current.seen.push(seen);
          return name === "entities" ? wrapped : wrapped[0];
        });
      }
      if (name === "random" || name === "shuffle") { current.random = true; return run.apply(host, args); }
      if (probing && !hostReads.test(name)) return run.apply(host, args);
      if (name === "runNative") return native(run, args);
      if (hostReads.test(name)) {
        const result = probing ? run.apply(host, args) : within(READ, () => run.apply(host, args));
        aside(() => note(name, text(args), text(result)));
        return result;
      }
      // The settling after a tp changes nothing that the tp did not.
      if (name === "settleTeleport") return within(WRITE, () => run.apply(host, args));
      const result = within(WRITE, () => run.apply(host, args));
      aside(() => {
        const changed = (result as Result | undefined)?.success !== false;
        wrote(`${name} ${text(args)} ${text(result)}`, changed, /^summon|^broadcast|^damage|^showClick/.test(name) ? "once" : "write");
        if (changed) touchHost(name, args, result as Result | undefined);
      });
      // A bound store writes later, outside this wrapper.
      return result;
    };
  }
  /** The report of a failed line comes after it. */
  function failure(run: () => unknown): unknown {
    lap();
    try { return run(); }
    finally {
      const at = Date.now(), ms = at - mark;
      mark = at;
      if (!last || last.caller !== current || !counting) current.ms[CORE] += ms;
      else for (const [index, level] of levels.entries()) {
        const label = last.labels[index]!;
        totals[level][label]![1]! += ms;
        if (label === quietLabel) totals.subtree[index]! += ms;
      }
    }
  }

  function share(): NonNullable<UnchangedLines["timed"]> {
    const result = {ticks: timedTicks.length, median: [...timedTicks].sort((a, b) => a - b)[timedTicks.length >> 1] ?? 0, outside: timed.get("")?.[1] ?? 0,
      strict: {}, loose: {}, kept: {}, tree: [0, 0, 0] as [number, number, number]};
    for (const [place, [count, ms]] of timed) {
      if (!place) continue;
      const known = seenLines.get(place);
      for (const [index, level] of levels.entries()) {
        const table = result[level] as Record<string, [number, number]>;
        for (const [label, times] of Object.entries(known?.classes[index] ?? {unrecorded: 1})) {
          const part = times / (known?.count ?? 1), entry = table[label] ??= [0, 0];
          entry[0] += count * part; entry[1] += ms * part;
        }
        if (known) result.tree[index]! += ms * known.tree[index]! / known.count;
      }
    }
    return result;
  }

  Object.assign(globalThis, {je2beLines: {enter, leave, select}});
  return {
    start(at) {
      if (ticks > traced) {
        timing = true; mark = timedStart = at; timedLine = ""; timedStack.length = 0;
        return;
      }
      active = true; counting = ticks > 0; mark = at; part = CORE; selecting = 0; probing = inHost = false; stack.length = 0; last = undefined;
      occurrences = new Map(); now = new Map(); distinct.clear();
      current = Object.assign(root, frame("", "", 0, root.line, root.ir));
    },
    end() {
      if (timing) {
        lapTimed();
        timing = false;
        timedTicks.push(mark - timedStart);
        return;
      }
      lap();
      active = false;
      if (counting) {
        totals.ticks++;
        for (const i of [0, 1, 2] as const) totals.outside[i] += root.ms[i];
        for (const i of [0, 1, 2] as const) totals.subtree[i] += root.below[i];
        for (const [kind, ids] of distinct) totals.reads[kind] = (totals.reads[kind] ?? 0) + ids.size;
        totals.probeMs += probeMs;
      }
      probeMs = 0;
      past = now;
      ticks++;
    },
    result: () => ({...totals, timed: share()}),
  };
}
