import { BEDROCK_BLOCK_LIMIT, BLOCK_LIMIT_RULE, countsFilledBlocks, entityTarget, executeCommand, functionCall, readsResult, resolvePosition, rewriteRuntimeNative, selectRuntimeEntities, RuntimeState, type BlockReadTable, type ChainOrder, type CommandIR, type CommandResult, type EventCriterion, type ExecutionBudget, type ExecutionContext, type ExecutionHost, type ExecutionResult, type FunctionLine, type RecipeTable, type RuntimeBlockTable, type ScoreChanges, type ScoreWatch } from "@je2be/core/host";
import { world, type Player } from "@minecraft/server";
import { BlockReads } from "./block-reads.ts";
import { Diagnostics, failureCode, UNDELEGATED } from "./diagnostics.ts";
import { CommandEvents } from "./command-events.ts";
import { ClickForms, type FormPresenter } from "./click-forms.ts";
import { EntityRoster, rosterBlindHost } from "./entity-roster.ts";
import { executionHost } from "./execution-host.ts";
import { holderTarget, FakePlayers, onlinePlayers, projectHolder, readDisplaySlots, readScores } from "./holders.ts";
import { nativeCommand } from "./host-api.ts";
import { executeNative, scoreBlindTerminal, type NativeCommand, type NativeCommandResolver } from "./native.ts";
import { probeHooks, type LineSkipper, type ReuseObserver } from "./probe-hooks.ts";
import { refusedOverlap } from "./clone-area.ts";
import { rememberedWrite } from "./remembered-blocks.ts";
import { forgetPots } from "./decorated-pot.ts";
import { runRewrite, type RewriteHost } from "./rewrites.ts";
import { runSelected } from "./selected-targets.ts";
import { project, snapshot, type Projection, type Scores } from "./score-projection.ts";
import { budgetFailure, throwOnBudget, launchDeadline } from "./tick-budget.ts";

// ランタイムのセッション：スコアの同期、制限付き実行、チェーンの待ち行列（#634 で host.ts から分割）。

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
  /** The data packs' recipes (#1043). */
  recipes?: RecipeTable;
  clickForm?: FormPresenter;
  warn?: (message: string) => void;
  /** Shared with the command that switches its mode (#905); otherwise the session has its own, writing to `warn`. */
  diagnostics?: Diagnostics;
  itemIds?: readonly (readonly [string, string])[];
  lecternIds?: readonly (readonly [string, string])[];
  blockStates?: BlockReadTable;
};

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

/**
 * Host operations that cannot change BE scoreboards: reads, block writes and diagnostics. Any other host operation (an
 * entity summoned or killed, an item command, a native delegate…) makes the next writable sync read BE again (#770).
 */
const scoreBlindHost: ReadonlySet<string> = new Set([
  "entities", "entityById", "random", "takeRewards", "broadcast", "entityPredicateFlag", "readEntityEffect", "readEntityEquipment", "readEntitySlot", "lookedAtEntity", "readFluid", "readDisplayNbt", "readFallingBlock", "isBlockLoaded", "relatedEntities", "entityMotion", "entityUuid",
  "readEntityField", "readEntityItemNbt", "hasNativeBlockCondition", "readBlock", "readBlockCandidates", "matchBlock",
  "writeBlock", "readBlockNbt", "editBlockNbt", "placeContainer", "blockNbtStore", "worldSpawn", "isLoaded", "readBiome", "heightmapY", "worldTime", "gameRule", "keepGameRule", "shuffle", "diagnostic", "unsupportedLine", "spectate", "readEntityAttributes", "writeEntityAttribute", "readExperience", "writeExperience",
]);

/**
 * Score-blind host operations that change blocks besides the one they name, such as a chest beside a placed one. The rest
 * only read, or drop what they change from `BlockReads` themselves. Any operation that is not score-blind may change blocks (#1320).
 */
const blockWriters: ReadonlySet<string> = new Set(["writeBlock", "placeContainer"]);

/** Delegated BE commands that change no block or container. Unknown commands may (#1320). */
export function blockBlindNative(command: string): boolean {
  if (!command.startsWith("execute ")) return blockBlindRun(command);
  const at = command.lastIndexOf(" run ");
  return at < 0 || blockBlindRun(command.slice(at + 5));
}
function blockBlindRun(run: string): boolean {
  return /^(?:particle|playsound|stopsound|say|tellraw|titleraw|title|tag)\s|^gamerule \S+$/.test(run);
}

/**
 * BE commands that cannot change a scoreboard value or remove a score holder synchronously (#770): block writes, sounds,
 * particles, messages, tags and gamerule queries, optionally behind `execute` without `store`, and `execute` conditions
 * without `run`. The converter's native block conditions run `gamerule commandblockoutput` as a query.
 * A BE function or any other command may.
 */
export function scoreBlindNative(command: string): boolean {
  if (/(?:^|\s)store\s/.test(command)) return false;
  if (!command.startsWith("execute ")) return scoreBlindRun(command);
  const at = command.lastIndexOf(" run ");
  return at < 0 || scoreBlindRun(command.slice(at + 5));
}
function scoreBlindRun(run: string): boolean {
  return /^(?:setblock|fill|clone|particle|playsound|stopsound|say|tellraw|titleraw|title|tag)\s|^gamerule \S+$/.test(run);
}

/**
 * A native block condition of a chain (`execute if block …`, core's `nativeBlockConditionSource`) reads only blocks.
 * Like a score-blind terminal (#648), it needs no score projection first (#770).
 */
const blockConditionSource = (source: string): boolean => /^execute (?:if|unless) blocks? /.test(source);

/** What the host needs to split a large fill (#1016) and to count the changed blocks when the line reads them (#1085). */
function fillArea(command: NonNullable<CommandIR["command"]>, context: ExecutionContext, source: string, host?: ExecutionHost): Pick<NativeCommand, "fill"> {
  if (command.name !== "fill") return {};
  const [from, to] = ["from", "to"].map(name => resolvePosition(command.nodes.find(node => node.name === name)!, source, context, host));
  const limit = host?.gameRule?.(BLOCK_LIMIT_RULE);
  return {fill: {corners: [from!, to!], limit: typeof limit === "number" ? limit : BEDROCK_BLOCK_LIMIT, count: readsResult(source) && countsFilledBlocks(command)}};
}

/** What the host needs to count the items of a `clear` when the line reads the number (#1316). */
function clearedItems(command: NonNullable<CommandIR["command"]>, context: ExecutionContext, source: string, state: RuntimeState): Pick<NativeCommand, "clear"> {
  if (command.name !== "clear" || !readsResult(source)) return {};
  const max = command.nodes.find(node => node.name === "maxCount")?.value;
  if (max?.kind !== "number" || max.value !== 0) return {clear: "removed"};
  const target = entityTarget(command.nodes.find(node => node.name === "targets")?.value);
  const players = target && selectRuntimeEntities(state, context, target, true);
  // Without a readable target, Bedrock's own report stands.
  return Array.isArray(players) ? {clear: {players: players.map(player => player.id)}} : {};
}

/** The `^` coordinates of a block write, resolved for what follows the written blocks (#1167). */
function resolvedLocals(command: NonNullable<CommandIR["command"]>, native: string, context: ExecutionContext, source: string, host?: ExecutionHost): Pick<NativeCommand, "written"> {
  if (!["setblock", "fill", "clone", "place"].includes(command.name)) return {};
  const local = command.nodes.filter(({value}) => value?.kind === "coordinates" && value.coordinates[0]?.kind === "local");
  if (!local.length) return {};
  const positions = local.map(node => resolvePosition(node, source, context, host).map(Math.floor).join(" "));
  let next = 0;
  return {written: native.replace(/\^\S* \^\S* \^\S*/g, () => positions[next++ % positions.length]!)};
}

/** Safety limits of one execution. Inside a tick, the tick's own deadline applies instead of `timeExpired`; without either, `launchDeadline` from the call. */
export interface ExecutionLimits { budget?: ExecutionBudget; timeExpired?: () => boolean }

const known = (result: CommandResult): ExecutionResult => "status" in result ? {success: false, error: "unknown native result"} : result;
/** Calls from a Bedrock implementation back into converted functions, each of which needs native stack (#1152). */
const REWRITE_DEPTH = 16;

/** One instance tracks whether a failed projection makes subsequent execution unsafe. */
export class RuntimeSession {
  readonly state: RuntimeState;
  private readonly blockReads = new BlockReads();
  private readonly queuedScoreEvents: [holder: string, criteria: readonly EventCriterion[]][] = [];
  private consistent = true;
  private unknownNative = false;
  private restricted = false;
  /** The changes not projected yet because a custom command cannot write to BE. */
  private pendingScores: ScoreWatch | undefined;
  /** `objective\0holder` keys whose BE target (an unloaded entity) was unavailable. */
  private readonly deferred = new Set<string>();
  /** Inside runTick: BE changes only through this session until the tick ends (#770). */
  private ticking = false;
  /** Shared deadline for the writable tick, supplied by the scheduler. */
  private timeExpired: (() => boolean) | undefined;
  /**
   * Inside a tick, BE's managed scores and display slots equal the runtime's: a writable sync has read them, and since
   * then only projections of runtime changes and score-blind operations have touched BE. A writable sync skips the read.
   */
  private observed = false;
  /** The entities and tags read since the last operation that may have changed them, inside a tick (#1321, #1505). */
  private readonly roster = new EntityRoster();
  /** Player names online at the last writable sync; undefined before the first one. */
  private online: Set<string> | undefined;
  private readonly skips: LineSkipper | undefined;
  private chainCommands: ReadonlyMap<string, string> | undefined;
  private pendingNative: { changes: ScoreChanges | undefined; after: Scores; run: () => CommandResult; source: string }[] = [];
  /** Inside `executeWritable`: what projects the scores changed so far before a native command. */
  private writing: {
    flush: () => Projection; beforeNative: Parameters<typeof executeCommand>[4]; timeExpired: () => boolean;
    /** A budget stop inside a Bedrock implementation, which cannot pass it on. It stops the execution around it (#1364). */
    overrun?: CommandResult;
  } | undefined;
  private rewriteDepth = 0;
  /** Chains moved to the writable phase (#93 decision 2), in launch order. */
  private queuedChains: { run: () => void; order?: ChainOrder }[] = [];
  readonly diagnostics: Diagnostics;
  /** What commands achieve at once (#1239). */
  private readonly events: CommandEvents;
  /** Function lines (`function:line`) that failed as unsupported (#679). */
  readonly unsupportedLines = new Set<string>();
  constructor(state = new RuntimeState(), resolveNative?: NativeCommandResolver, options: SessionOptions = {}) {
    this.state = state;
    this.events = new CommandEvents(state, (holder, criteria) => {
      // Inside a command the execution's own watch projects the change.
      if (this.writing) this.changeEventScores(holder, criteria);
      else this.recordScoreEvent(holder, criteria);
    });
    this.diagnostics = options.diagnostics ?? new Diagnostics(options.warn);
    state.host ??= executionHost((terminal, context, source, origin) => {
      const withArea = (native: NativeCommand): NativeCommand => ({...native, ...fillArea(terminal, context, source, state.host), ...clearedItems(terminal, context, source, state), ...resolvedLocals(terminal, native.command, context, source, state.host), ...rememberedWrite(terminal, native.command, context, source, state.host!), ...refusedOverlap(terminal, context, source, state.host)});
      const run = (native: NativeCommand) => runSelected(state, this.roster, terminal, context, this.skips) ?? this.native(context, withArea(native));
      const defer = (command: string) => this.deferChainCommand(source, withArea({command, completion: "synchronous"}), context);
      // A command-block chain delegates what the converter planned. In the launcher callback, other global delegates
      // would leave an unknown result the converter has not accounted for, so only a runtime rewrite runs, in order
      // with the chain's own deferred commands (#747).
      const chainRestricted = this.chainCommands !== undefined && this.restricted;
      if (this.chainCommands) {
        const command = this.chainCommands.get(source);
        if (command !== undefined) return this.restricted
          ? defer(command)
          : run({command, completion: "synchronous"});
      }
      const native = chainRestricted ? undefined : resolveNative?.(source);
      if (native) return this.restricted ? {status: "unknown"} : run(native);
      // Data pack lines reached from a chain fail or delegate like those of data pack execution (#353, #452, #747).
      if (options.rewriteNative) {
        const rewritten = rewriteRuntimeNative(terminal, source, options.macroBlocks, options.recipes);
        if (rewritten.status === "rewritten" || rewritten.status === "unchanged") {
          if (chainRestricted) return defer(rewritten.command);
          return this.restricted ? {status: "unknown"} : run({command: rewritten.command, completion: "synchronous"});
        }
        const reason = rewritten.status === "invalid" ? rewritten.message : rewritten.issues.map(issue => issue.message).join("; ");
        return this.undelegated(source, origin, reason);
      }
      if (options.failUndelegated) return this.undelegated(source, origin);
    }, options, () => this.chainCommands, state.scores, this.blockReads, this.roster);
    const host = state.host as unknown as Record<string, unknown>;
    for (const [name, operation] of Object.entries(host)) {
      if (typeof operation !== "function" || name === "runNative") continue;
      const scoreBlind = scoreBlindHost.has(name);
      if (scoreBlind && !blockWriters.has(name)) continue;
      host[name] = (...args: unknown[]) => {
        if (!scoreBlind) this.observed = false;
        return this.blockReads.changing(() => (operation as (...args: unknown[]) => unknown).apply(host, args));
      };
    }
    for (const [name, operation] of Object.entries(host)) {
      if (typeof operation !== "function" || name === "runNative" || rosterBlindHost.has(name)) continue;
      host[name] = (...args: unknown[]) => this.changingEntities(name, args, () => (operation as (...args: unknown[]) => unknown).apply(host, args));
    }
    const {itemCommand, damageEntity, killEntity} = state.host;
    if (itemCommand) state.host.itemCommand = operation => this.events.items(operation, () => itemCommand(operation));
    if (damageEntity) state.host.damageEntity = (id, damage) => this.events.damage(id, () => damageEntity(id, damage));
    if (killEntity) state.host.killEntity = id => this.events.kills(() => [world.getEntity(id)], () => killEntity(id));
    state.host.takeRewards = () => this.events.take();
    this.rewriteHost = {
      state,
      change: edit => {
        if (!this.consistent) throw Error("inconsistent session");
        if (!this.writing) this.beginRestricted();
        return edit();
      },
      runCommand: (command, context) => {
        forgetPots();
        if (!this.writing) return known(this.executeNativeNow(command, context));
        if (!this.writing.flush().ok) return {success: false, error: "score projection failed before native command"};
        const result = known(this.native(context, {command, completion: "synchronous"}));
        this.runRewards();
        return result;
      },
      runFunction: (id, context) => {
        forgetPots();
        if (this.rewriteDepth >= REWRITE_DEPTH) throw Error(`more than ${REWRITE_DEPTH} nested calls between Bedrock implementations and functions`);
        this.rewriteDepth++;
        try {
          const {writing} = this;
          if (writing) {
            const result = executeCommand(this.state, functionCall(id), undefined, context, writing.beforeNative, false, writing.timeExpired);
            if (budgetFailure(result) !== undefined) writing.overrun ??= result;
            return known(result);
          }
          // From an event handler or interval of `Rewrite.start`: the budgets of a function launched directly (#1109, #1173).
          const ir = functionCall(id);
          const run = this.execute(ir, context, undefined, {timeExpired: launchDeadline(Date.now())});
          if (run.status !== "executed") return {success: false, error: `runtime is ${run.status}`};
          const failure = budgetFailure(run.core);
          if (failure === undefined) return known(run.core);
          // The function stopped halfway, so the next tick must not commit what it left (#873).
          this.halt();
          console.warn(`[je2be] runtime stopped: Bedrock implementation: ${ir.source}: ${failure}`);
          return {success: false, error: failure};
        } finally { this.rewriteDepth--; }
      },
    };
    state.host.bedrockFunction = (id, context, args) => {
      if (!this.writing) return {success: false, error: "unsupported Bedrock implementation in a command callback"};
      // It can change blocks without a command.
      try { return this.roster.changing(() => this.blockReads.changing(() => runRewrite(this.rewriteHost, id, context, args))); } finally { forgetPots(); }
    };
    if (options.continueOnUnsupported) state.host.unsupportedLine = (error, source, origin) => {
      this.unsupportedLines.add(`${origin.function}:${origin.line}`);
      this.diagnostics.report("UNSUPPORTED", origin, source, error);
    };
    state.host.functionFailure = (id, line, error, source) => {
      const code = failureCode(line, error);
      // Reported where they are found, with the rewrite's reason (`undelegated`) or only when the session continues.
      if (code !== "UNSUPPORTED" && code !== "NO_BE_COMMAND") this.diagnostics.report(code, {function: id, line}, source, error);
    };
    state.host.diagnostic = message => this.diagnostics.report("STORE_FAILED", state.executing, undefined, message);
    const forms = new ClickForms(this, options.clickForm);
    state.host.showClickText = (ir, context) => {
      if (this.restricted) {
        this.queueChain(() => { this.executeQueued(ir, context); });
        return {success: true, result: 1};
      }
      return forms.display(ir, context);
    };
    state.lines = this.skips = probeHooks.skip?.(state, this.roster);
  }
  get isConsistent(): boolean { return this.consistent; }
  /** Run one tick's work: between `beginTick` and `endTick`, BE changes only through this session (#770). */
  beginTick(timeExpired?: () => boolean): void {
    this.ticking = true;
    this.observed = false;
    this.roster.begin();
    this.timeExpired = timeExpired;
    forgetPots();
    this.blockReads.begin();
    this.skips?.begin();
  }
  endTick(): void {
    this.skips?.end();
    this.blockReads.end();
    forgetPots();
    this.ticking = false;
    this.observed = false;
    this.roster.end();
    this.timeExpired = undefined;
  }
  checkTickTime(phase: string): void {
    if (this.timeExpired?.()) throw Error(`time budget exceeded at ${phase}`);
  }
  private native(context: ExecutionContext, native: NativeCommand): CommandResult {
    if (!scoreBlindNative(native.command)) this.observed = false;
    return this.runTracked(context, native);
  }
  /** Run a delegated command and forget the kept block reads and entity listings that it may change. */
  private runTracked(context: ExecutionContext, native: NativeCommand): CommandResult {
    this.skips?.worldChanged();
    probeHooks.reuse?.ran(native.command);
    const run = () => this.roster.native(native.command, () => this.events.native(native.command, () => executeNative(context, native)));
    return blockBlindNative(native.command) ? run() : this.blockReads.changing(run);
  }
  /** Run an operation that may change which entities there are. A store it returns writes later. */
  private changingEntities(name: string, given: readonly unknown[], run: () => unknown): unknown {
    probeHooks.reuse?.ran(name);
    const result = this.roster.operation(name, given, run);
    return typeof result === "function" ? (...args: unknown[]) => this.changingEntities(name, args, () => (result as (...args: unknown[]) => unknown)(...args)) : result;
  }
  /** The rewards of a command that ran outside the executor, which runs those of its own commands. */
  private runRewards(): void {
    for (const {id, context} of this.events.take()) this.rewriteHost.runFunction(id, context);
  }
  /**
   * Project pending changes, then capture changes made by native commands to managed scores.
   * `writable` is false inside a custom command, where deferred entity projections cannot be retried.
   */
  syncScores(writable = true): void {
    if (!this.consistent) throw Error("inconsistent session");
    try {
      if (this.pendingScores) {
        const flush = (changes: ScoreChanges | undefined, after: Scores) => {
          const projection = changes ? project(changes, after, this.deferred) : {ok: true as const};
          if (!projection.ok) throw Error(`score projection failed for ${projection.target}: ${projection.error.message}`);
        };
        for (const pending of this.pendingNative) {
          this.observed = false;
          flush(pending.changes, pending.after);
          const result = pending.run();
          if (!("status" in result) && !result.success) {
            const place = `deferred ${pending.source}: ${result.error}`;
            this.diagnostics.once(place, `[je2be] ${place}`);
          }
        }
        this.pendingNative = [];
        // The commands of a restricted chain ran late, and so do their rewards: before the chains of this tick (#1239).
        this.queuedChains.unshift(...this.events.take().map(({id, context}) => ({run: () => { this.rewriteHost.runFunction(id, context); }})));
        flush(this.pendingScores.take(), this.state.scores);
        this.pendingScores.stop();
        this.pendingScores = undefined;
      }
      if (writable && this.observed) {
        if (probeHooks.reuse) this.checkScores(probeHooks.reuse);
        return;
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
      const board = this.state.scores;
      for (const [id, scores] of board.objectives) {
        const objective = world.scoreboard.getObjective(id);
        if (!objective) throw Error(`managed objective missing: ${id}`);
        readScores(objective, {keys: () => scores.keys(), set: (holder, value) => board.set(holder, id, value), delete: holder => board.removeScore(holder, id)}, players, this.deferred, unsettled);
      }
      if (writable && this.ticking) this.observed = true;
    } catch (error) { this.consistent = false; throw error; }
  }
  /** Compare the scores that a sync does not read with BE's (#1517). */
  private checkScores(reuse: ReuseObserver): void {
    for (const [id, scores] of this.state.scores.objectives) reuse.hit("scores", id, scores, () => {
      const again = new Map(scores);
      readScores(world.scoreboard.getObjective(id)!, again, onlinePlayers(), this.deferred);
      return again;
    });
  }
  halt(): void { this.consistent = false; }

  private undelegated(source: string, origin: FunctionLine | undefined, reason?: string): CommandResult {
    this.diagnostics.report("NO_BE_COMMAND", origin, source, reason);
    return {success: false, error: reason ? `${UNDELEGATED}: ${reason}` : UNDELEGATED};
  }

  deferChainCommand(source: string, native: NativeCommand, context: ExecutionContext): CommandResult {
    if (!this.consistent) return {success: false, error: "inconsistent session"};
    if (this.unknownNative) return {status: "unknown"};
    this.beginRestricted();
    this.pendingNative.push({changes: this.pendingScores!.take(), after: snapshot(this.state.scores), source, run: () => this.runTracked(context, native)});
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
      this.checkTickTime("queued command-block chains");
      if (!this.consistent) throw Error("inconsistent session");
      run();
    }
  }
  /** Run a delegated chain block synchronously after projecting pending scores. Writable phase only. */
  executeNativeNow(command: string, context: ExecutionContext): CommandResult {
    if (!this.consistent) return {success: false, error: "inconsistent session"};
    if (this.unknownNative) return {status: "unknown"};
    try { this.syncScores(); } catch (error) { return {success: false, error: String(error)}; }
    const result = this.native(context, {command, completion: "synchronous"});
    this.runRewards();
    return result;
  }

  private beginRestricted(): void {
    // Between callbacks in one tick, core commands read the unprojected scores.
    if (this.pendingScores) return;
    this.syncScores(false);
    this.pendingScores = this.state.scores.watch();
  }

  /** Apply a game event through the same deferred projection used by restricted commands. */
  recordScoreEvent(holder: string, criteria: readonly EventCriterion[]): void {
    if (this.consistent) this.changeEventScores(holder, criteria, () => { this.beginRestricted(); });
  }
  private changeEventScores(holder: string, criteria: readonly EventCriterion[], before?: () => void): void {
    for (const [objective, criterion] of this.state.scores.eventCriteria) {
      if (!criteria.includes(criterion)) continue;
      before?.();
      this.state.scores.change(holder, objective, 1);
    }
  }

  /**
   * Keep an event that Bedrock reports before the tick's command blocks but Java counts after them: the next tick tag is
   * the first to see it (#1425, #1485).
   */
  queueScoreEvent(holder: string, criteria: readonly EventCriterion[]): void { this.queuedScoreEvents.push([holder, criteria]); }

  /** Apply the queued events. Call after the chains of the tick's command blocks and before the tick tag. */
  recordQueuedScoreEvents(): void {
    if (!this.queuedScoreEvents.length) return;
    for (const [holder, criteria] of this.queuedScoreEvents.splice(0)) this.recordScoreEvent(holder, criteria);
    this.syncScores();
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
  executeRestricted(ir: CommandIR, context: ExecutionContext, chainCommands?: ReadonlyMap<string, string>, timeExpired: () => boolean = launchDeadline(Date.now())): CommandResult {
    if (!this.consistent) return {success: false, error: "inconsistent session"};
    if (this.unknownNative) return {status: "unknown"};
    this.beginRestricted();
    this.restricted = true;
    this.chainCommands = chainCommands;
    try { return executeCommand(this.state, ir, undefined, context, undefined, chainCommands !== undefined, timeExpired); }
    finally { this.restricted = false; this.chainCommands = undefined; }
  }
  runNative(dimension: string, command: string, completion: "synchronous" | "deferred") {
    if (!this.consistent) return { status: "inconsistent" as const };
    if (this.unknownNative) return { status: "unknown-native" as const };
    if (!scoreBlindNative(command)) this.observed = false;
    this.skips?.worldChanged();
    const result = this.roster.changing(() => this.blockReads.changing(() => nativeCommand(dimension, command, completion)));
    if (result.ok && result.value.status === "unknown") this.unknownNative = true;
    return { status: "executed" as const, result };
  }
  /** The session as Bedrock implementations see it, inside a function call or from an event (#1152). */
  readonly rewriteHost: RewriteHost;
  /** `chainCommands` delegates command-block terminals synchronously, as in a queued chain. */
  execute(ir: CommandIR, context?: ExecutionContext, chainCommands?: ReadonlyMap<string, string>, limits?: ExecutionLimits) {
    if (!this.consistent) return { status: "inconsistent" as const };
    if (this.unknownNative) return { status: "unknown-native" as const };
    try { this.syncScores(); } catch (error) { return { status: "inconsistent" as const, error: String(error) }; }
    this.chainCommands = chainCommands;
    try { return this.executeWritable(ir, context, limits); }
    finally { this.chainCommands = undefined; }
  }
  /** Run a queued command in the tick, whose failure nobody waits for. An exceeded budget still stops the tick. */
  executeQueued(ir: CommandIR, context: ExecutionContext): void {
    const run = this.execute(ir, context);
    if (run.status === "executed") throwOnBudget(ir.source, run.core);
  }
  private executeWritable(ir: CommandIR, context?: ExecutionContext, limits?: ExecutionLimits) {
    const scores = this.state.scores;
    const watch = scores.watch();
    let projection: Projection = {ok: true};
    const flush = () => {
      if (!projection.ok) return projection;
      // Without a change through the scoreboard's methods there is nothing to project (#770).
      const changes = watch.take();
      if (changes) projection = this.skips ? this.skips.aside(() => project(changes, scores, this.deferred)) : project(changes, scores, this.deferred);
      if (!projection.ok) this.consistent = false;
      return projection;
    };
    const outer = this.writing;
    const expired = this.timeExpired ?? limits?.timeExpired ?? launchDeadline(Date.now());
    const writing: NonNullable<RuntimeSession["writing"]> = this.writing = {
      flush, timeExpired: () => writing.overrun !== undefined || expired(),
      beforeNative: request => request.kind === "native" && (scoreBlindTerminal(request.command, request.context) || blockConditionSource(request.source)) || flush().ok ? undefined
        : {success: false, error: "score projection failed before native command"},
    };
    let core: ReturnType<typeof executeCommand>;
    try {
      try { core = executeCommand(this.state, ir, limits?.budget, context, writing.beforeNative, false, writing.timeExpired); }
      finally { this.writing = outer; }
      projection = flush();
    } finally { watch.stop(); }
    if ("status" in core) this.unknownNative = true;
    core = writing.overrun ?? core;
    return { status: "executed" as const, core, projection };
  }
}
