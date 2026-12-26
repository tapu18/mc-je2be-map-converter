// 読み込んだ IR を、実行時に行ごとのクロージャへ組み立てる（#1594）。パックには何も足さない。
// 対象の形と、解釈に戻す行の決め方は generate.ts と同じ。状態・ホスト・選択・委譲も、同じ runtime.ts の補助を呼ぶ。
import type { EntitySelector, NbtPathNode, Range } from "../../packages/core/src/command/arguments.ts";
import { irTextFormat } from "../../packages/core/src/command/ir-codec.ts";
import type { CommandIR, ExecuteStep, ParsedNode } from "../../packages/core/src/command/parser.ts";
import { lecternPlacement } from "../../packages/core/src/features/lectern/placement.ts";
import { terminalRoute, type RuntimeState } from "../../packages/core/src/runtime/command.ts";
import type { EntityHint, ExecutionContext, FunctionLine, Position, Rotation, RuntimeEntity } from "../../packages/core/src/runtime/context.ts";
import { entityTarget } from "../../packages/core/src/runtime/entity-selection.ts";
import { nativeBlockConditionSource } from "../../packages/core/src/runtime/execute-steps.ts";
import { staticExecuteRejection } from "../../packages/core/src/runtime/line-capability.ts";
import { dimensionId } from "../../packages/core/src/runtime/position.ts";
import type { LineKind } from "./generate.ts";
import { GeneratedRuntime, type GeneratedFunction, type GeneratedModule, type R } from "./runtime.ts";

class Unsupported extends Error {}
const no = (reason: string): never => { throw new Unsupported(reason); };

type C = ExecutionContext;
/** 選択で決まった store の保持者。段の順。 */
type Held = readonly (readonly string[])[] | undefined;
/** 残りの段と終端。分岐を作る行の段では、分岐を積んだら undefined、条件を満たさなければその理由を返す。 */
type Next = (c: C, d: number, h: Held) => R;
type Value = (c: C, d: number) => R;
type Test = (entity: RuntimeEntity, c: C) => boolean;
type Pick = (c: C) => readonly RuntimeEntity[] | string;
interface Store { key: string; success: boolean; /** 名前なら組み立てたときに決まる。 */ names?: readonly string[]; index: number }
/** `want`：`return run` の中で、結果を呼び出し元へ返す。`quiet`：その結果を、呼び出し元の行は報告しない。 */
interface Mode { want: boolean; quiet: boolean }
interface Line { run: Value; kind: LineKind }

const NONE = "no execution targets", FALSE = "condition failed";

/**
 * クロージャで入れ子にする関数の深さ。段を 1 つ通るごとに JS の呼び出しが 1 段深くなるので、BDS では深さの上限（128）の
 * 前にネイティブのスタックがあふれる。これより深い関数は解釈に戻し、深さの上限も解釈に数えさせる。
 */
export const nesting = {limit: 32};

/** 組み立てた行の表と、行の中だけで使う印を持つ。印はどれも、次の関数を呼ぶ前に読み終える。 */
class ClosureRuntime extends GeneratedRuntime {
  readonly added: {id: string; line: number; ir: CommandIR}[] = [];
  /** 直前の行が `return` で関数を終えた。 */
  returned = false;
  /** 直前の選択が、行全体の失敗で止まった。 */
  aborted = false;
  why = NONE;
  override nestable = nesting.limit;
  picked: C[] = [];
  held: Held[] = [];
  override origin(li: number): FunctionLine { const {id, line} = this.added[li]!; return {function: id, line}; }
  override source(li: number): string { return this.added[li]!.ir.source; }
  override ir(li: number): CommandIR { return this.added[li]!.ir; }
}

const inlineArguments = new Set(["tag", "type", "scores", "distance", "limit", "sort"]);
const inline = (selector: EntitySelector): boolean =>
  selector.arguments.every(({key, value}) => inlineArguments.has(key) && !(value.kind === "resource" && value.tag))
    && (selector.variable !== "s" || !selector.arguments.some(({key}) => key === "sort" || key === "limit"));
const word = (node: ParsedNode | undefined): string => node?.value?.kind === "word" ? node.value.value : no("objective");
const selectorOf = (node: ParsedNode | undefined): EntitySelector | undefined => node?.value?.kind === "selector" ? node.value.selector : undefined;
const bounds = ({min = -Infinity, max = Infinity}: Range): [number, number] => [min, max];
/** `as @s` のように分岐を作らない選択か。 */
const single = (node: ParsedNode | undefined): boolean => { const selector = selectorOf(node); return selector?.variable === "s" && inline(selector); };
const selecting = (step: ExecuteStep): ParsedNode | undefined => step.kind === "as" || step.kind === "at" ? step.nodes[0]
  : (step.kind === "positioned" || step.kind === "rotated") && step.nodes[0]?.name === "as" ? step.nodes[1] : undefined;

function position(node: ParsedNode | undefined, source: string): (p: Position) => Position {
  const value = node?.value;
  if (value?.kind !== "coordinates" || value.coordinates.length !== 3 || value.coordinates[0]!.kind === "local") return no("local or unknown coordinates");
  const tokens = source.slice(node!.start, node!.end).split(" ");
  const [x, y, z] = value.coordinates.map(({kind, value}, i) => kind === "relative" ? value
    // Java は、小数点のない vec3 の X・Z をブロックの中央にする（position.ts の resolvePosition と同じ）。
    : value + (node!.parser === "minecraft:vec3" && i !== 1 && /^-?\d+$/.test(tokens[i] ?? "") ? 0.5 : 0)) as [number, number, number];
  const [rx, ry, rz] = value.coordinates.map(({kind}) => kind === "relative") as [boolean, boolean, boolean];
  if (rx && ry && rz) return p => [p[0] + x, p[1] + y, p[2] + z];
  if (!rx && !ry && !rz) return () => [x, y, z];
  return p => [rx ? p[0] + x : x, ry ? p[1] + y : y, rz ? p[2] + z : z];
}

/** 関数 1 本を組み立てる。 */
class Assembler {
  private readonly rt: ClosureRuntime;
  private readonly host: ClosureHost;
  private readonly id: string;
  private li = 0;
  constructor(host: ClosureHost, id: string) { this.host = host; this.rt = host.rt; this.id = id; }

  function(lines: readonly CommandIR[], numbers: readonly number[] | undefined): GeneratedFunction {
    const {rt, id} = this, first = rt.added.length, body: Value[] = [], kinds: [LineKind, string?][] = [];
    let returns = false;
    for (const [index, ir] of lines.entries()) {
      const li = this.li = rt.added.push({id, line: numbers?.[index] ?? index + 1, ir}) - 1;
      if (ir.command?.name === "return") returns = true;
      try {
        const {run, kind} = this.line(ir, {want: false, quiet: false});
        body.push(run);
        kinds.push([kind]);
      } catch (error) {
        if (!(error instanceof Unsupported)) throw error;
        if (ir.command?.name === "return") { rt.added.length = first; throw error; }
        kinds.push(["line", error.message]);
        body.push((c, d) => { const t = rt.line(li, c, d); if (typeof t === "string") rt.fail(li, t); return t; });
      }
    }
    for (const [kind, reason] of kinds) this.host.count(kind, reason);
    const count = body.length;
    if (!count) return () => { rt.start(id); return undefined; };
    if (!returns) return (c, d) => {
      if (d > rt.nestable) return rt.call(id, c, d);
      rt.start(id);
      for (let i = 0; i < count; i++) {
        if (++rt.n >= rt.next) rt.check(first + i, d);
        body[i]!(c, d);
      }
      return undefined;
    };
    return (c, d) => {
      if (d > rt.nestable) return rt.call(id, c, d);
      rt.start(id);
      for (let i = 0; i < count; i++) {
        if (++rt.n >= rt.next) rt.check(first + i, d);
        const result = body[i]!(c, d);
        if (rt.returned) { rt.returned = false; return result; }
      }
      return undefined;
    };
  }

  private line(ir: CommandIR, mode: Mode): Line {
    const {command} = ir, {rt, li} = this;
    if (ir.macro) no("macro");
    if (!command) return no("condition without run");
    const rejection = staticExecuteRejection(ir);
    if (rejection) no(`rejected: ${rejection.kind}`);
    const fan = ir.context.some(step => { const node = selecting(step); return !!node && !single(node); });
    const stores: Store[] = [];
    let dynamic = 0;
    for (const step of ir.context) if (step.kind === "store") {
      const [how, kind, target, objective] = step.nodes;
      if (kind?.name !== "score") no(`store ${kind?.name}`);
      const value = target?.value, name = value?.kind === "name" && value.value !== "*" ? value.value : undefined;
      if (name === undefined && value?.kind !== "selector") no("store holder");
      stores.push({key: word(objective), success: how?.name === "success", ...(name === undefined ? {index: dynamic++} : {index: -1, names: [name]})});
    }

    let kind: LineKind = "full", quiet = false, terminal: Next;
    if (command.name === "return") {
      if (stores.length || mode.want) no("return behind store");
      const {run} = command;
      if (run) {
        if (run.command?.name === "return") no("return run return");
        const calls = run.command?.name === "function", target = calls ? run.command!.nodes[0]?.value : undefined;
        if (target?.kind === "resource" && !target.tag && !rt.state.functions.has(target.id)) no("return run of a missing function");
        const inner = this.line(run, {want: true, quiet: calls}), go = inner.run;
        kind = inner.kind;
        terminal = (c, d) => {
          if (++rt.n >= rt.next) rt.check(li, d);
          const result = go(c, d);
          rt.returned = true;
          // 関数が返した失敗は、その関数の行で報告してある。
          return result === undefined ? "return fail" : typeof result === "string" && !calls ? rt.fail(li, result) : result;
        };
      } else {
        const value = command.nodes[0]?.value;
        const result = value?.kind === "number" ? value.value : command.nodes[0]?.name === "fail" ? "return fail" : no("return");
        terminal = () => { rt.returned = true; return result; };
      }
      quiet = true;
    } else {
      const made = this.value(ir), {run} = made;
      kind = made.kind;
      quiet = !!made.quiet;
      const report = !mode.want && !fan && !quiet;
      if (stores.length) {
        const S = rt.state.scores, reversed = [...stores].reverse();
        terminal = (c, d, h) => {
          const result = run(c, d);
          if (report && typeof result === "string") rt.fail(li, result);
          // Java は後ろの store から書く。結果を返さない関数では書かない。
          if (result !== undefined) for (const {key, success, names, index} of reversed) {
            const value = typeof result === "number" ? success ? 1 : result : 0;
            for (const holder of names ?? h![index]!) S.set(holder, key, value);
          }
          return result;
        };
      } else terminal = report ? (c, d) => { const t = run(c, d); if (typeof t === "string") rt.fail(li, t); return t; } : run;
    }
    if (!ir.context.length) return {kind, run: terminal as Value};

    const report = mode.want && !mode.quiet ? (error: string): R => error : (error: string): R => rt.fail(li, error);
    if (!fan) return {kind, run: this.steps(ir, terminal, report) as Value};

    const push: Next = dynamic ? (c, _d, h) => { rt.picked.push(c); rt.held.push(h); return undefined; } : c => { rt.picked.push(c); return undefined; };
    const select = this.steps(ir, push, error => { rt.aborted = true; return error; });
    const {want} = mode, returning = command.name === "return";
    // Java と同じく、すべての分岐の選択と条件を先に済ませてから、終端を順に動かす。
    return {kind, run: (c, d) => {
      const picked: C[] = rt.picked = [], held: Held[] | undefined = dynamic ? rt.held = [] : undefined;
      rt.why = NONE;
      const stopped = select(c, d, undefined);
      if (rt.aborted) { rt.aborted = false; return report(stopped as string); }
      let total = 0, succeeded = false, last: R = stopped === undefined ? rt.why : stopped;
      const count = picked.length;
      for (let i = 0; i < count; i++) {
        last = terminal(picked[i]!, d, held && held[i]);
        if (returning && rt.returned) return last;
        if (typeof last === "number") { total += last; succeeded = true; }
      }
      if (want) return count > 1 && succeeded ? total : last;
      // 報告は製品と同じく行ごとに 1 回。
      if (!succeeded && !quiet && typeof last === "string") rt.fail(li, last);
      return undefined;
    }};
  }

  // ---- execute の段 ----

  /** 後ろの段から順につなぐ。 */
  private steps(ir: CommandIR, last: Next, abort: (error: string) => R): Next {
    let next = last, held = ir.context.filter(step => step.kind === "store" && step.nodes[2]?.value?.kind === "selector").length;
    for (const step of [...ir.context].reverse()) next = this.step(step, ir, next, abort, () => --held);
    return next;
  }

  private step(step: ExecuteStep, ir: CommandIR, next: Next, abort: (error: string) => R, held: () => number): Next {
    const [first, second] = step.nodes;
    switch (step.kind) {
      case "as": return this.each(first, (c, e) => ({executor: e.id, position: c.position, rotation: c.rotation, anchor: c.anchor, dimension: c.dimension}), next, abort);
      case "at": return this.each(first, (c, e) => ({executor: c.executor!, position: e.position, rotation: e.rotation, anchor: c.anchor, dimension: dimensionId(e.dimension)}), next, abort);
      case "positioned": {
        if (first?.name === "as") return this.each(second, (c, e) => ({executor: c.executor!, position: e.position, rotation: c.rotation, anchor: c.anchor, dimension: c.dimension}), next, abort);
        const at = position(first, ir.source);
        return (c, d, h) => next({executor: c.executor!, position: at(c.position), rotation: c.rotation, anchor: "feet", dimension: c.dimension}, d, h);
      }
      case "rotated": {
        if (first?.name === "as") return this.each(second, (c, e) => ({executor: c.executor!, position: c.position, rotation: e.rotation, anchor: c.anchor, dimension: c.dimension}), next, abort);
        const value = first?.value;
        if (value?.kind !== "coordinates" || value.coordinates.length !== 2) return no("rotated");
        const [a, b] = value.coordinates as [typeof value.coordinates[0], typeof value.coordinates[0]], ra = a!.kind === "relative", rb = b!.kind === "relative", x = a!.value, y = b!.value;
        return (c, d, h) => next({executor: c.executor!, position: c.position, rotation: [ra ? c.rotation[0] + x : x, rb ? c.rotation[1] + y : y] as Rotation, anchor: c.anchor, dimension: c.dimension}, d, h);
      }
      case "align": {
        const axes = first?.value?.kind === "word" ? first.value.value : no("align"), x = axes.includes("x"), y = axes.includes("y"), z = axes.includes("z"), {floor} = Math;
        return (c, d, h) => {
          const p = c.position;
          return next({executor: c.executor!, position: [x ? floor(p[0]) : p[0], y ? floor(p[1]) : p[1], z ? floor(p[2]) : p[2]], rotation: c.rotation, anchor: c.anchor, dimension: c.dimension}, d, h);
        };
      }
      case "anchored": {
        const anchor = (first?.value?.kind === "word" ? first.value.value : no("anchored")) as C["anchor"];
        return (c, d, h) => next({executor: c.executor!, position: c.position, rotation: c.rotation, anchor, dimension: c.dimension}, d, h);
      }
      case "if": case "unless": return this.condition(step, ir, next, abort);
      case "store": {
        const {rt} = this, {objectives} = rt.state.scores, key = word(step.nodes[3]);
        if (step.nodes[2]?.value?.kind === "name") return (c, d, h) => objectives.has(key) ? next(c, d, h) : abort("unknown objective");
        const pick = this.select(step.nodes[2]), index = held();
        return (c, d, h) => {
          if (!objectives.has(key)) return abort("unknown objective");
          const list = pick(c);
          if (typeof list === "string") return abort(list);
          if (!list.length) return NONE;
          const names = list.map(rt.holder);
          return next(c, d, index ? [...h!, names] : [names]);
        };
      }
      default: return no(`execute ${step.kind}`);
    }
  }

  private each(node: ParsedNode | undefined, make: (c: C, entity: RuntimeEntity) => C, next: Next, abort: (error: string) => R): Next {
    const {rt, li} = this, selector = selectorOf(node);
    if (selector && single(node)) {
      const test = this.filter(selector);
      return (c, d, h) => {
        const entity = rt.entity(c.executor);
        return !entity || test && !test(entity, c) ? NONE : next(make(c, entity), d, h);
      };
    }
    const pick = this.select(node), self = selector?.variable === "s";
    return (c, d, h) => {
      const list = pick(c);
      if (typeof list === "string") return abort(list);
      if (!self) rt.fan(list.length, li, d);
      for (const entity of list) {
        const result = next(make(c, entity), d, h);
        if (result !== undefined) { if (rt.aborted) return result; rt.why = result as string; }
      }
      return undefined;
    };
  }

  private condition(step: ExecuteStep, ir: CommandIR, next: Next, abort: (error: string) => R): Next {
    const {rt, li} = this, S = rt.state.scores, [kind, second, third, fourth, fifth, sixth] = step.nodes, wanted = step.kind === "if";
    switch (kind?.name) {
      case "score": {
        const objective = word(third), left = this.holder(second, abort);
        if (fourth?.name === "matches" && fifth?.value?.kind === "range") {
          const [min, max] = bounds(fifth.value.range);
          const test = (holder: string, c: C, d: number, h: Held): R => {
            const a = S.get(holder, objective);
            if (a === undefined && rt.noObjective(li, objective)) return FALSE;
            return (a !== undefined && a >= min && a <= max) === wanted ? next(c, d, h) : FALSE;
          };
          return typeof left !== "string" ? left(test) : (c, d, h) => {
            const a = S.get(left, objective);
            if (a === undefined && rt.noObjective(li, objective)) return FALSE;
            return (a !== undefined && a >= min && a <= max) === wanted ? next(c, d, h) : FALSE;
          };
        }
        const operator = fourth?.name ?? "";
        if (!["=", "<", "<=", ">", ">="].includes(operator)) no("score comparison");
        // 上限と下限の組にすると、演算子ごとに関数を呼ばずに済む：lt・eq・gt のどれで成り立つか。
        const lt = operator[0] === "<", gt = operator[0] === ">", eq = operator.includes("=");
        const other = word(sixth), right = this.holder(fifth, abort);
        const test = (l: string, r: string, c: C, d: number, h: Held): R => {
          const a = S.get(l, objective), b = S.get(r, other);
          if (a === undefined && rt.noObjective(li, objective) || b === undefined && rt.noObjective(li, other)) return FALSE;
          return (a !== undefined && b !== undefined && (a < b ? lt : a > b ? gt : eq)) === wanted ? next(c, d, h) : FALSE;
        };
        if (typeof left === "string") return typeof right === "string" ? (c, d, h) => test(left, right, c, d, h) : right((r, c, d, h) => test(left, r, c, d, h));
        if (typeof right === "string") return left((l, c, d, h) => test(l, right, c, d, h));
        return (c, d, h) => left((l, c, d, h) => right((r, c, d, h) => test(l, r, c, d, h))(c, d, h))(c, d, h);
      }
      case "entity": {
        const selector = selectorOf(second);
        if (selector && single(second)) {
          const test = this.filter(selector);
          return (c, d, h) => {
            const entity = rt.entity(c.executor);
            return (!!entity && (!test || test(entity, c))) === wanted ? next(c, d, h) : FALSE;
          };
        }
        const pick = this.select(second);
        return (c, d, h) => {
          const list = pick(c);
          return typeof list === "string" ? abort(list) : list.length > 0 === wanted ? next(c, d, h) : FALSE;
        };
      }
      case "data": {
        if (fourth?.value?.kind !== "nbtPath") return no("if data path");
        const {path} = fourth.value;
        if (second?.name === "storage" && third?.value?.kind === "resource") {
          const test = this.storageTest(third.value.id, path);
          return (c, d, h) => test() === wanted ? next(c, d, h) : FALSE;
        }
        if (second?.name !== "entity") return no(`if data ${second?.name}`);
        const one = this.one(third), format = irTextFormat(ir);
        return (c, d, h) => {
          const entity = one(c);
          if (typeof entity === "string") return abort(entity);
          const values = rt.entityPath(entity, path, format);
          return typeof values === "string" ? abort(values) : values.length > 0 === wanted ? next(c, d, h) : FALSE;
        };
      }
      case "block": {
        const block = third?.value;
        if (block?.kind !== "block" || block.nbt) return no("if block with NBT");
        const at = position(second, ir.source), query = nativeBlockConditionSource(step, ir.source), predicate = block.bedrockPredicate, H = rt.state.host!, {floor} = Math;
        const plain = {id: block.id, tag: block.tag, states: block.states};
        return (c, d, h) => {
          let matched: boolean | string | undefined;
          // チェーンから呼ばれたときは、チェーンが対応を持つ条件だけを BE の条件に渡す。
          if (rt.chain && rt.delegated(query)) matched = rt.nativeBlock(query, c, wanted, li);
          else {
            const p = at(c.position), where: Position = [floor(p[0]), floor(p[1]), floor(p[2])];
            matched = predicate ? H.matchBlock!(c.dimension, where, predicate) : rt.block(c.dimension, where, plain);
          }
          if (matched === undefined) return abort("block position not loaded");
          return typeof matched === "string" ? abort(matched) : matched === wanted ? next(c, d, h) : FALSE;
        };
      }
      case "dimension": {
        const target = dimensionId(second?.value?.kind === "resource" && !second.value.tag ? second.value.id : no("if dimension"));
        return (c, d, h) => (c.dimension === target) === wanted ? next(c, d, h) : FALSE;
      }
      default: return no(`if ${kind?.name}`);
    }
  }

  private storageTest(id: string, path: readonly NbtPathNode[]): () => boolean {
    const {rt} = this, G = rt.state.storage, [node] = path;
    if (path.length === 1 && node?.kind === "key") { const {key} = node; return () => G.get(id).value.has(key); }
    if (path.length === 1 && node?.kind === "filter" && node.compound && node.filter.type === "compound" && node.filter.value.size === 1) {
      const [[key, {type, value}]] = node.filter.value as unknown as [[string, {type: string; value: unknown}]];
      if (["byte", "short", "int", "string"].includes(type)) return () => {
        const tag = G.get(id).value.get(key);
        return tag !== undefined && tag.type === type && tag.value === value;
      };
    }
    return () => rt.path(G.get(id), path).length > 0;
  }

  // ---- 終端 ----

  /** `quiet` は、失敗を呼び出し先の行で報告するもの。 */
  private value(ir: CommandIR): {kind: LineKind; run: Value; quiet?: true} {
    const command = ir.command!, {nodes} = command, {rt, li} = this;
    if (command.name === "function") {
      const target = nodes[0]?.value;
      if (target?.kind === "resource" && !target.tag && nodes.length === 1 && rt.state.functions.has(target.id)) {
        const slot = this.host.slot(target.id);
        return {kind: "full", run: (c, d) => slot.run(c, d + 1), quiet: true};
      }
      return {kind: "term", run: (c, d) => rt.term(li, c, d)};
    }
    const direct = command.name === "scoreboard" ? this.scoreboard(nodes) : command.name === "data" ? this.data(ir, nodes) : undefined;
    if (direct) return {kind: "full", run: direct};
    const route = terminalRoute(ir);
    if (route.kind === "family") return {kind: "family", run: (c, d) => rt.family(li, c, d)};
    const block = nodes[1]?.value;
    if (route.kind === "world" && ["setblock", "fill", "clone", "tag", "particle", "playsound"].includes(command.name)
      && !(block?.kind === "block" && (block.sign || block.container)) && !lecternPlacement(command)) {
      return {kind: "native", run: (c, d) => rt.native(li, c, d)};
    }
    return {kind: "term", run: (c, d) => rt.term(li, c, d)};
  }

  private scoreboard(nodes: readonly ParsedNode[]): Value | undefined {
    const {rt} = this, S = rt.state.scores, [group, operation, target, objective, fifth, source, sourceObjective] = nodes;
    if (group?.name !== "players") return;
    // undefined は、引数のない `@s`。
    const holder = this.simpleHolder(target);
    if (holder === false || objective?.value?.kind !== "word") return;
    const key = objective.value.value;
    const held = (act: (holder: string) => R): Value => holder !== undefined ? () => act(holder)
      : c => { const self = rt.self(c.executor); return self === undefined ? NONE : act(self); };
    switch (operation?.name) {
      case "set": {
        if (fifth?.value?.kind !== "number") return;
        const amount = fifth.value.value;
        return held(name => S.set(name, key, amount) ? amount : "score set failed");
      }
      case "add": case "remove": {
        if (fifth?.value?.kind !== "number") return;
        const amount = fifth.value.value, subtract = operation.name === "remove";
        return held(name => S.change(name, key, amount, subtract) ?? "score change failed");
      }
      case "get": return held(name => S.get(name, key) ?? "score missing");
      case "operation": {
        const from = this.simpleHolder(source);
        if (from === false || fifth?.value?.kind !== "word" || sourceObjective?.value?.kind !== "word") return;
        const op = fifth.value.value as Parameters<typeof S.operation>[2], other = sourceObjective.value.value;
        if (holder !== undefined && from !== undefined) return () => S.operation(holder, key, op, from, other) ?? "score operation failed";
        return c => {
          const self = rt.self(c.executor);
          return self === undefined ? NONE : S.operation(holder ?? self, key, op, from ?? self, other) ?? "score operation failed";
        };
      }
    }
    return;
  }

  private data(ir: CommandIR, nodes: readonly ParsedNode[]): Value | undefined {
    const {rt} = this, G = rt.state.storage, [operation, kind, target, path] = nodes;
    const scale = nodes[4]?.value?.kind === "number" ? nodes[4].value.value : undefined;
    if (path?.value?.kind !== "nbtPath") return;
    const nodesOfPath = path.value.path;
    if (kind?.name === "storage" && target?.value?.kind === "resource") {
      const {id} = target.value, value = nodes[6]?.value;
      if (operation?.name === "get") return () => rt.dataGet(rt.path(G.get(id), nodesOfPath), scale, "expected one value");
      if (operation?.name === "modify" && nodes[4]?.name === "set" && nodes[5]?.name === "value" && value?.kind === "nbt" && nodes.length === 7) {
        const [node] = nodesOfPath, tag = value.value;
        if (nodesOfPath.length === 1 && node?.kind === "key" && (tag.type === "byte" || tag.type === "int" || tag.type === "string")) {
          const {key} = node, {type, value} = tag;
          return () => rt.setKey(id, key, type, value);
        }
        return () => rt.setStorage(id, nodesOfPath, tag);
      }
    }
    if (kind?.name === "entity" && operation?.name === "get" && terminalRoute(ir).kind === "family") {
      const selector = selectorOf(target);
      if (selector?.variable !== "s" || selector.arguments.length) return;
      const format = irTextFormat(ir);
      return c => {
        const entity = rt.entity(c.executor);
        return entity ? rt.dataGet(rt.entityPath(entity, nodesOfPath, format), scale, "no elements match the path") : "no entity was found";
      };
    }
    return;
  }

  // ---- 部品 ----

  /** 名前、引数のない `@s` なら undefined、どちらでもなければ false。 */
  private simpleHolder(node: ParsedNode | undefined): string | undefined | false {
    const value = node?.value;
    if (value?.kind === "name") return value.value === "*" ? false : value.value;
    return value?.kind === "selector" && value.selector.variable === "s" && !value.selector.arguments.length ? undefined : false;
  }
  /** 条件の保持者。名前ならそのまま、選択なら、決まった名前で続きを呼ぶ段を作るもの。 */
  private holder(node: ParsedNode | undefined, abort: (error: string) => R): string | ((then: (holder: string, c: C, d: number, h: Held) => R) => Next) {
    const {rt} = this, simple = this.simpleHolder(node);
    if (typeof simple === "string") return simple;
    if (simple === undefined) return then => (c, d, h) => { const name = rt.self(c.executor); return name === undefined ? NONE : then(name, c, d, h); };
    const pick = this.select(node);
    return then => (c, d, h) => {
      const list = pick(c);
      if (typeof list === "string") return abort(list);
      return !list.length ? NONE : list.length > 1 ? abort("expected one score holder") : then(rt.holder(list[0]!), c, d, h);
    };
  }
  private one(node: ParsedNode | undefined): (c: C) => RuntimeEntity | string {
    const {rt} = this, selector = selectorOf(node);
    if (selector?.variable === "s" && !selector.arguments.length) return c => rt.entity(c.executor) ?? "no entity was found";
    const pick = this.select(node);
    return c => {
      const list = pick(c);
      return typeof list === "string" ? list : list.length === 1 ? list[0]! : list.length ? "only one entity is allowed" : "no entity was found";
    };
  }

  private select(node: ParsedNode | undefined): Pick {
    const {rt} = this, H = rt.state.host!, target = entityTarget(node?.value) ?? no("selector");
    if (target.kind !== "selector" || !inline(target.selector)) return c => rt.select(c, target);
    const {selector} = target, args = selector.arguments, {variable} = selector, test = this.filter(selector);
    if (variable === "s") return c => { const entity = rt.entity(c.executor); return entity && (!test || test(entity, c)) ? [entity] : []; };
    const tags = args.flatMap(({key, value, negated}) => key === "tag" && value.kind === "string" && value.value && !negated ? [value.value] : []);
    const without = args.flatMap(({key, value, negated}) => key === "tag" && value.kind === "string" && value.value && negated ? [value.value] : []);
    const type = args.flatMap(({key, value, negated}) => key === "type" && value.kind === "resource" && !negated ? [value.id] : [])[0];
    const onlyPlayers = ["a", "p", "r"].includes(variable), players = onlyPlayers || type === "minecraft:player";
    const hint: EntityHint | undefined = players || tags.length || without.length || type !== undefined ? {tags, playersOnly: players, ...(type !== undefined && !players && {type}), ...(without.length && {without})} : undefined;
    const limitArgument = args.find(({key}) => key === "limit")?.value, sortArgument = args.find(({key}) => key === "sort")?.value;
    const limit = limitArgument?.kind === "number" ? limitArgument.value : ["p", "r", "n"].includes(variable) ? 1 : Infinity;
    const sort = sortArgument?.kind === "string" ? sortArgument.value : variable === "p" || variable === "n" ? "nearest" : variable === "r" ? "random" : "arbitrary";
    if (sort === "random") return c => rt.select(c, target);
    const keep = onlyPlayers ? test ? (e: RuntimeEntity, c: C) => e.type === "minecraft:player" && test(e, c) : (e: RuntimeEntity) => e.type === "minecraft:player" : test;
    const list = keep ? (c: C): readonly RuntimeEntity[] => {
      const found: RuntimeEntity[] = [];
      for (const entity of H.entities(hint)) if (keep(entity, c)) found.push(entity);
      return found;
    } : () => H.entities(hint);
    if (sort !== "arbitrary") { const sign = sort === "nearest" ? 1 : -1; return c => rt.sorted(list(c).slice(), c.position, sign, limit); }
    return limit === Infinity ? list : c => list(c).slice(0, limit);
  }

  /** 引数がなければ undefined。 */
  private filter(selector: EntitySelector): Test | undefined {
    const {rt} = this, S = rt.state.scores, self = selector.variable === "s";
    const tests = selector.arguments.flatMap(({key, value, negated}): Test[] => {
      if (key === "type" && value.kind === "resource") { const {id} = value; return [negated ? e => e.type !== id : e => e.type === id]; }
      if (key === "tag" && value.kind === "string") {
        const tag = value.value;
        return [!tag ? e => !e.tags.length !== !!negated : negated ? e => !e.tags.includes(tag) : e => e.tags.includes(tag)];
      }
      if (key === "scores" && value.kind === "scores") return Object.entries(value.scores).map(([objective, range]): Test => {
        const [min, max] = bounds(range);
        return e => { const score = S.get(rt.holder(e), objective); return score !== undefined && score >= min && score <= max; };
      });
      if (key === "distance" && value.kind === "range") {
        const [min, max] = bounds(value.range);
        return [(e, c) => {
          if (!self && dimensionId(e.dimension) !== c.dimension) return false;
          const distance = Math.sqrt(rt.distance(e, c.position));
          return distance >= min && distance <= max;
        }];
      }
      return [];
    });
    const [a, b] = tests;
    if (tests.length < 2) return a;
    if (tests.length === 2) return (e, c) => a!(e, c) && b!(e, c);
    return (e, c) => { for (const test of tests) if (!test(e, c)) return false; return true; };
  }
}

interface Slot { run: GeneratedFunction }
export class ClosureHost {
  readonly rt: ClosureRuntime;
  readonly kinds: Record<LineKind, number> = {full: 0, native: 0, family: 0, term: 0, line: 0};
  readonly reasons: Record<string, number> = {};
  readonly refused = new Map<string, string>();
  private readonly functions = new Map<string, GeneratedFunction | null>();
  private readonly slots = new Map<string, Slot>();
  constructor(rt: ClosureRuntime) { this.rt = rt; }
  count(kind: LineKind, reason?: string): void { this.kinds[kind]++; if (reason) this.reasons[reason] = (this.reasons[reason] ?? 0) + 1; }

  /** 初めて呼ばれたときに組み立てる。行の復元（#774）と同じで、読み込みは延ばさない。関数ごと解釈に残すものは undefined。 */
  function(id: string): GeneratedFunction | undefined {
    let made = this.functions.get(id);
    if (made === undefined) this.functions.set(id, made = this.assemble(id));
    return made ?? undefined;
  }
  private assemble(id: string): GeneratedFunction | null {
    const {state} = this.rt, refuse = (reason: string) => { this.refused.set(id, reason); return null; };
    // BE 側の実装（Tier3）と読めない関数は、製品の経路に任せる。
    if (state.bedrockFunctions.has(id)) return refuse("bedrock function");
    const read = state.functions.read(id);
    if (!read?.ok) return refuse("unreadable");
    if (read.lines.some(line => line.macro)) return refuse("macro");
    try { return new Assembler(this, id).function(read.lines, read.numbers); }
    catch (error) { if (error instanceof Unsupported) return refuse(error.message); throw error; }
  }
  /** 関数の呼び出し先。組み立ては最初の呼び出しまで遅らせるので、再帰する関数も扱える。 */
  slot(id: string): Slot {
    let slot = this.slots.get(id);
    if (!slot) {
      const {rt} = this, made: Slot = slot = {run: (c, d) => {
        made.run = this.function(id) ?? ((c, d) => rt.call(id, c, d));
        return made.run(c, d);
      }};
      this.slots.set(id, slot);
    }
    return slot;
  }
}

/** 状態ごとの組み立ての結果。計測と照合で見る。 */
export const assembled = new WeakMap<RuntimeState, ClosureHost>();
/** `installGenerated` に渡すモジュール。生成したファイルは要らない。 */
export const closureModule: GeneratedModule = {
  ids: [], lines: [],
  runtime: state => new ClosureRuntime(state, closureModule),
  make: rt => {
    const host = new ClosureHost(rt as ClosureRuntime);
    assembled.set(rt.state, host);
    return id => host.function(id);
  },
};
