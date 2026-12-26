import { deserializeCommandIR, irTextFormat, setIrTextFormat } from "../../packages/core/src/command/ir-codec.ts";
import type { NbtPathNode, TextFormat } from "../../packages/core/src/command/arguments.ts";
import type { CommandIR } from "../../packages/core/src/command/parser.ts";
import { matchVirtualEntityPath } from "../../packages/core/src/features/entity_nbt/virtual.ts";
import { dataGetResult } from "../../packages/core/src/features/storage/runtime.ts";
import type { NbtTag } from "../../packages/core/src/nbt/nbt.ts";
import { defaultExecutionBudget, executeCommand, functionCall, isNoResult, noResult, SKIPPED, terminalRoute, type BudgetExceeded, type Outcome, type RuntimeState } from "../../packages/core/src/runtime/command.ts";
import { dimensionId, findEntity, scoreHolder, selectRuntimeEntities, type ExecutionContext, type FunctionLine, type Position, type RuntimeEntity } from "../../packages/core/src/runtime/context.ts";
import type { CommandResult, ExecutionResult } from "../../packages/core/src/runtime/index.ts";
import { copyPlainNbt, setNbtPath } from "../../packages/core/src/runtime/nbt-mutation.ts";
import { getNbtPath } from "../../packages/core/src/runtime/nbt-path.ts";
import { ambiguousBlock, blockCandidates, namesBlock } from "../../packages/core/src/runtime/world.ts";
import { generatedHook } from "./hook.ts";

/** コマンドか関数の結果。number は成功、string は失敗の理由、undefined は結果なし（`return` のない関数）。 */
export type R = number | string | undefined;
export type GeneratedFunction = (context: ExecutionContext, depth: number) => R;
/** [関数の番号, .mcfunction の行番号, 元の行]。IR が要る行は、元の行の代わりに直列化した IR を持つ。 */
type Line = readonly [fn: number, line: number, source: string, encoded?: 1];
export interface GeneratedModule {
  ids: readonly string[];
  lines: readonly Line[];
  /** 関数の表か、名前から引くもの（クロージャは初めて引いたときに組み立てる）。 */
  make: (rt: GeneratedRuntime) => Record<string, GeneratedFunction> | ((id: string) => GeneratedFunction | undefined);
  runtime?: (state: RuntimeState) => GeneratedRuntime;
}

/** 予算で止まった。生成コードの入口まで巻き戻す。 */
class Stop extends Error {
  readonly result: CommandResult;
  constructor(result: CommandResult) { super("generated code stopped"); this.result = result; }
}

type Writing = {beforeNative?: Parameters<typeof executeCommand>[4]; timeExpired: () => boolean; overrun?: CommandResult};
const silent: ReadonlySet<string> = new Set(["condition failed", "no execution targets", "return fail"]);
/** 時間の上限を確かめる間隔（コマンド数）。ホストに渡す命令のあとは必ず確かめる。 */
const CHECK_EVERY = 16;
const limits = defaultExecutionBudget;

/** 生成コードが使う実行時の補助。状態とホストは製品のものをそのまま使う。 */
export class GeneratedRuntime {
  readonly state: RuntimeState;
  n = 0;
  next = 0;
  branches = 0;
  private readonly module: GeneratedModule;
  private readonly decoded: (CommandIR | undefined)[] = [];
  private readonly terminals: (CommandIR | undefined)[] = [];
  writing: Writing = {timeExpired: () => false};
  nesting = 0;
  /** これより深い関数は解釈に戻す。解釈はフレームを自前で積むので、ネイティブのスタックを使わない。 */
  nestable = Infinity;
  /** コマンドブロックのチェーンから呼ばれた（`nativeBlockConditions`）。 */
  chain = false;
  /** 入れ子の executeCommand が使った量。 */
  charged: [instructions: number, branches: number] = [0, 0];

  constructor(state: RuntimeState, module: GeneratedModule) { this.state = state; this.module = module; }

  origin(li: number): FunctionLine { const [fn, line] = this.module.lines[li]!; return {function: this.module.ids[fn]!, line}; }
  source(li: number): string { const line = this.module.lines[li]!; return line[3] ? this.ir(li).source : line[2]; }
  ir(li: number): CommandIR {
    let ir = this.decoded[li];
    if (!ir) {
      const read = deserializeCommandIR(this.module.lines[li]![2]);
      if (!read.ok) throw Error(read.diagnostic);
      this.decoded[li] = ir = read.document.ir;
    }
    return ir;
  }
  /** 終端だけの IR。`source` は委譲の対応表の鍵なので元の行のまま。 */
  private terminal(li: number): CommandIR {
    let ir = this.terminals[li];
    if (!ir) {
      const whole = this.ir(li);
      ir = {...whole, context: []};
      setIrTextFormat(ir, irTextFormat(whole));
      this.terminals[li] = ir;
    }
    return ir;
  }

  // ---- 予算 ----
  private stop(limit: "instructions" | "depth" | "branches" | "time", li: number, depth: number): never {
    const origin = this.origin(li), source = this.source(li);
    const error = ({instructions: "instruction", depth: "depth", branches: "branch", time: "time"} as const)[limit];
    const result: BudgetExceeded = {success: false, error: `${error} budget exceeded`, budget: {limit, origin, source, instructions: this.n, branches: this.branches, depth}};
    this.state.host?.functionFailure?.(origin.function, origin.line, result.error, source);
    throw new Stop(result);
  }
  /** `n` が `next` に届いたときだけ呼ばれる。 */
  check(li: number, depth: number): void {
    if (this.writing.timeExpired()) this.stop("time", li, depth);
    if (this.n > limits.instructions) this.stop("instructions", li, depth);
    this.next = Math.min(this.n + CHECK_EVERY, limits.instructions + 1);
  }
  deep(li: number, depth: number): void { this.n++; this.stop("depth", li, depth); }
  fan(count: number, li: number, depth: number): void {
    if ((this.branches += count) > limits.branches) this.stop("branches", li, depth);
  }

  // ---- 診断 ----
  fail(li: number, error: string): string {
    if (silent.has(error)) return error;
    const {host} = this.state, origin = this.origin(li), source = this.source(li);
    host?.functionFailure?.(origin.function, origin.line, error, source);
    const reason = error.startsWith(SKIPPED) ? error.slice(SKIPPED.length) : error;
    if (reason === error && !error.startsWith("unsupported")) return error;
    host?.unsupportedLine?.(reason, source, origin);
    return SKIPPED + reason;
  }
  /** スコアがないとき、目的変数がなければ失敗として報告する。 */
  noObjective(li: number, objective: string): boolean {
    if (this.state.scores.objectives.has(objective)) return false;
    this.fail(li, "unknown objective");
    return true;
  }
  start(id: string): void { this.state.host?.functionStarted?.(id); }

  // ---- 選択 ----
  entity(id: string | undefined): RuntimeEntity | undefined { return id === undefined ? undefined : findEntity(this.state.host, id); }
  self(id: string | undefined): string | undefined { const entity = this.entity(id); return entity && scoreHolder(entity); }
  holder(entity: RuntimeEntity): string { return scoreHolder(entity); }
  dimension(id: string): string { return dimensionId(id); }
  select(context: ExecutionContext, target: Parameters<typeof selectRuntimeEntities>[2]): RuntimeEntity[] | string {
    const found = selectRuntimeEntities(this.state, context, target);
    return Array.isArray(found) ? found : found.error;
  }
  distance(entity: RuntimeEntity, from: readonly number[]): number {
    const [x, y, z] = entity.position, dx = x - from[0]!, dy = y - from[1]!, dz = z - from[2]!;
    return dx * dx + dy * dy + dz * dz;
  }
  sorted(entities: RuntimeEntity[], from: readonly number[], sign: number, limit: number): RuntimeEntity[] {
    return entities.sort((a, b) => sign * (this.distance(a, from) - this.distance(b, from))).slice(0, limit);
  }

  /** チェーンが、このブロックの条件に BE の条件を用意しているか。 */
  delegated(source: string): boolean { return this.state.host!.hasNativeBlockCondition?.(source) !== false; }
  /** BE の条件としてのブロックの条件。`unless` も BE の文に入っているので、`wanted` で「一致したか」に戻す。 */
  nativeBlock(source: string, context: ExecutionContext, wanted: boolean, li: number): boolean {
    const command = {name: "gamerule", nodes: []}, origin = this.origin(li);
    this.state.executing = origin;
    const failure = this.writing.beforeNative?.({kind: "native", command, context, source});
    if (failure) throw new Stop(failure);
    const result = this.state.host!.runNative?.(command, context, source, origin) ?? {success: false as const, error: "unsupported command"};
    if ("status" in result) throw new Stop(result);
    this.next = this.n;
    return result.success === wanted;
  }
  /** BE の条件に直せないブロックの条件。execute-steps.ts の `block`（nbt なし）と同じ判定。 */
  block(dimension: string, at: Position, block: {id: string; tag: boolean; states: Record<string, string>}): boolean | string {
    const host = this.state.host!, ids = block.tag ? this.state.blockTags.get(block.id) : [block.id];
    if (!ids) return `unsupported block tag: #${block.id}`;
    const candidates = blockCandidates(host, dimension, at);
    if ("error" in candidates) return candidates.error;
    let matches = 0;
    for (const actual of candidates) {
      if (!ids.some(id => namesBlock(id, actual))) continue;
      let same = true;
      for (const key in block.states) if (actual.states[key] !== block.states[key]) { same = false; break; }
      if (same) matches++;
    }
    return matches === 0 ? false : matches === candidates.length ? true : ambiguousBlock.error;
  }

  // ---- NBT ----
  path(root: NbtTag, path: readonly NbtPathNode[]): NbtTag[] { return getNbtPath(root, path); }
  entityPath(entity: RuntimeEntity, path: readonly NbtPathNode[], format: TextFormat): NbtTag[] | string {
    const found = matchVirtualEntityPath(this.state.host, entity, path, format);
    return found.ok ? found.values : found.error;
  }
  dataGet(values: NbtTag[] | string, scale: number | undefined, none: string): R {
    if (typeof values === "string") return values;
    if (values.length !== 1) return values.length ? "expected one value" : none;
    return toR(dataGetResult(values[0]!, scale));
  }
  setStorage(id: string, path: readonly NbtPathNode[], value: NbtTag): R {
    return setNbtPath(this.state.storage.writable(id), path, copyPlainNbt(value)) || "nothing changed";
  }
  /** `set value` で、最上位のキー 1 つと数か文字列のとき。 */
  setKey(id: string, key: string, type: "byte" | "int" | "string", value: number | string): R {
    const root = this.state.storage.writable(id).value, before = root.get(key);
    if (before !== undefined && before.type === type && before.value === value) return "nothing changed";
    root.set(key, {type, value} as NbtTag);
    return 1;
  }

  // ---- 解釈と委譲 ----
  private rewards(depth: number): void {
    const rewards = this.state.host?.takeRewards?.();
    if (rewards) for (const {id, context} of rewards) { this.n++; this.call(id, context, depth + 2); }
  }
  /** `ir` の 1 命令は、呼び出し元の行として数えてある。途中でまた生成コードに入ると、その分は `n` に直接足される。 */
  private interpret(ir: CommandIR, context: ExecutionContext, depth: number, origin?: FunctionLine): R {
    this.charged = [0, 0];
    const result = (executeCommand as (...args: unknown[]) => CommandResult)(this.state, ir,
      {instructions: limits.instructions - this.n + 1, depth: limits.depth, branches: limits.branches - this.branches}, context,
      this.writing.beforeNative, false, this.writing.timeExpired, {depth, ...(origin && {origin})});
    this.n += this.charged[0] - 1;
    this.branches += this.charged[1];
    this.next = this.n;
    if ("budget" in result) throw new Stop({...result, budget: {...result.budget, instructions: this.n, branches: this.branches}});
    if ("status" in result) throw new Stop(result);
    if (!result.success && result.error === "score projection failed before native command") throw new Stop(result);
    return toR(result);
  }
  /** 行をまるごと解釈する。 */
  line(li: number, context: ExecutionContext, depth: number): R { return this.interpret(this.ir(li), context, depth, this.origin(li)); }
  /** execute の段は生成コードで済ませ、終端だけを解釈する。 */
  term(li: number, context: ExecutionContext, depth: number): R { return this.interpret(this.terminal(li), context, depth, this.origin(li)); }
  /** 生成しなかった関数を呼ぶ。`depth` は、生成した関数と同じく、呼ぶ先の行の深さ。 */
  call(id: string, context: ExecutionContext, depth: number): R {
    return this.interpret(functionCall(id), context, depth - 1);
  }
  /** 同期して評価するファミリーの終端。フレームを作らない。 */
  family(li: number, context: ExecutionContext, depth: number): R {
    const ir = this.terminal(li), route = terminalRoute(ir);
    if (route.kind !== "family") throw Error(`not a family: ${ir.source}`);
    this.state.executing = this.origin(li);
    const result = route.family.execute(this.state, ir, context);
    this.rewards(depth);
    this.next = this.n;
    // 段のない行を、製品はフレームを作らずに評価し、理由をそのまま返す。
    return this.ir(li).context.length ? terminalResult(result) : toR(result);
  }
  /** BE のコマンドとして動く終端。製品と同じ射影と委譲を通る。 */
  native(li: number, context: ExecutionContext, depth: number): R {
    const command = this.ir(li).command!, source = this.ir(li).source, origin = this.origin(li);
    this.state.executing = origin;
    const failure = this.writing.beforeNative?.({kind: "native", command, context, source});
    if (failure) throw new Stop(failure);
    const result = this.state.host?.runNative?.(command, context, source, origin) ?? {success: false as const, error: "unsupported command"};
    if ("status" in result) throw new Stop(result);
    this.rewards(depth);
    this.next = this.n;
    return terminalResult(result);
  }
}

/** 終端の結果。未対応の終端は、Java で失敗した命令と同じく行だけが失敗する（#679）。 */
function terminalResult(result: ExecutionResult): R {
  return !result.success && result.error.startsWith("unsupported") ? SKIPPED + result.error : toR(result);
}
function toR(result: ExecutionResult): R {
  return result.success ? result.result : isNoResult(result) ? undefined : result.error;
}
const toOutcome = (value: R): Outcome => value === undefined ? noResult()
  : typeof value === "number" ? {success: true, result: value, explicitReturn: true} : {success: false, error: value, explicitReturn: true};

/** 切り替え。`enabled` が false なら今までどおり解釈する。`entries` は生成コードに入った回数。 */
export const generated: {enabled: boolean; /** 使うモジュールの番号（`installGenerated` に渡した順）。 */ use: number; entries: number; /** 最後に予算で止まったときの結果。 */ stopped?: CommandResult; /** 最初に入ったときに呼ぶ。 */ entered?: () => void} = {enabled: true, use: 0, entries: 0};

/** 計測と照合で比べる 3 つの方式。`installGenerated(生成したモジュール, closureModule)` の順でつないだときの番号。 */
export const modes = ["interpreted", "generated", "closure"] as const;
export type Mode = typeof modes[number];
export function useMode(mode: Mode): void {
  generated.enabled = mode !== "interpreted";
  generated.use = mode === "closure" ? 1 : 0;
}

/** 生成したモジュールを、差し込み口につなぐ。複数渡すと `generated.use` で切り替える。 */
export function installGenerated(...modules: readonly GeneratedModule[]): void {
  const sessions = new WeakMap<RuntimeState, {writing?: Writing}>();
  type Entry = {rt: GeneratedRuntime; lookup: (id: string) => GeneratedFunction | undefined};
  const runtimes = new WeakMap<RuntimeState, (Entry | undefined)[]>();
  // 生成コードが使った量。それを呼んだ実行の量に足して、ホストへ知らせる。
  let instructions = 0, branches = 0, active: GeneratedRuntime | undefined;
  const watch = (state: RuntimeState): (Entry | undefined)[] => {
    const {host} = state;
    if (host) {
      const report = host.executionCharged;
      host.executionCharged = (own, fanned) => {
        if (active) { active.charged = [own, fanned]; return; }
        report?.(own + instructions, fanned + branches);
        instructions = branches = 0;
      };
    }
    return [];
  };
  const prepare = (state: RuntimeState, module: GeneratedModule): Entry => {
    const rt = module.runtime?.(state) ?? new GeneratedRuntime(state, module), functions = module.make(rt);
    return {rt, lookup: typeof functions === "function" ? functions : id => Object.hasOwn(functions, id) ? functions[id] : undefined};
  };
  generatedHook.session = (state, session) => { sessions.set(state, session as {writing?: Writing}); };
  generatedHook.run = (state, id, context, args, depth) => {
    if (!generated.enabled || args) return;
    let entries = runtimes.get(state);
    if (!entries) runtimes.set(state, entries = watch(state));
    const entry = entries[generated.use] ??= prepare(state, modules[generated.use]!), run = entry.lookup(id);
    const session = sessions.get(state), {rt} = entry;
    // コマンドブロックの中（書き込めない段階）は、委譲を後に回す製品の経路に任せる。
    if (!run || session && !session.writing) return;
    if (depth + 1 > rt.nestable) return;
    // 解釈に戻した行から、また生成コードに入った。同じ予算で数え続ける。
    if (rt.nesting) {
      rt.nesting++;
      try { return toOutcome(run(context, depth + 1)); } finally { rt.nesting--; }
    }
    rt.writing = session?.writing ?? {timeExpired: () => false};
    rt.n = rt.branches = rt.next = 0;
    rt.nesting = 1;
    active = rt;
    rt.chain = !!state.host?.nativeBlockConditions;
    if (!generated.entries++) generated.entered?.();
    try { return toOutcome(run(context, depth + 1)); }
    catch (error) {
      if (!(error instanceof Stop)) throw error;
      // 製品の Tier3 の実装と同じ止め方（session.ts の overrun）。外側の実行も時間切れとして止まる。
      rt.writing.overrun ??= error.result;
      generated.stopped = error.result;
      return "success" in error.result ? error.result as Outcome : {success: false, error: "unknown native result"};
    } finally {
      rt.nesting = 0;
      active = undefined;
      instructions += rt.n;
      branches += rt.branches;
    }
  };
}
