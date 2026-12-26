import type { EntitySelector, NbtPathNode, Range } from "../../packages/core/src/command/arguments.ts";
import { deserializeCommandIR, irTextFormat } from "../../packages/core/src/command/ir-codec.ts";
import type { CommandIR, ExecuteStep, ParsedNode } from "../../packages/core/src/command/parser.ts";
import { lecternPlacement } from "../../packages/core/src/features/lectern/placement.ts";
import { terminalRoute } from "../../packages/core/src/runtime/command.ts";
import type { Datapacks } from "../../packages/core/src/runtime/datapacks.ts";
import { dimensionId } from "../../packages/core/src/runtime/position.ts";
import { nativeBlockConditionSource } from "../../packages/core/src/runtime/execute-steps.ts";
import { staticExecuteRejection } from "../../packages/core/src/runtime/line-capability.ts";
import { entityTarget } from "../../packages/core/src/runtime/entity-selection.ts";

/** 行の扱い。full：行全体が生成コード、native：委譲以外が生成コード、family・term：execute の段だけが生成コード、line：行ごと解釈する。 */
export type LineKind = "full" | "native" | "family" | "term" | "line";
export interface Generated {
  code: string;
  kinds: Record<LineKind, number>;
  /** 解釈に残した行の、理由ごとの数。 */
  reasons: Record<string, number>;
  /** 関数ごと解釈に残したもの。 */
  refused: {id: string; reason: string; lines: number}[];
  functions: number;
}

class Unsupported extends Error {}
const no = (reason: string): never => { throw new Unsupported(reason); };
const str = (value: unknown): string => JSON.stringify(value);
const float = (value: number): string => Object.is(value, -0) ? "-0" : String(value);

/** 定数の JS 表記。NBT の Map、bigint、型付き配列を含む。 */
function literal(value: unknown): string {
  if (value === undefined) return "undefined";
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value === "number") return float(value);
  if (value === null || typeof value !== "object") return str(value);
  if (Array.isArray(value)) return `[${value.map(literal).join(",")}]`;
  if (value instanceof Map) return `new Map(${literal([...value])})`;
  if (value instanceof BigInt64Array) return `new BigInt64Array(${literal([...value])})`;
  if (value instanceof Int8Array || value instanceof Int32Array) return `new ${value.constructor.name}(${literal([...value])})`;
  return `{${Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => `${str(k)}:${literal(v)}`).join(",")}}`;
}

/** 実行コンテキストの各部を表す JS の式。`whole` は、変わっていなければそのまま渡せるオブジェクト。 */
interface Context { e: string; p: string; r: string; a: string; m: string; whole?: string | undefined }
const contextExpression = (c: Context): string => c.whole ?? `{executor:${c.e},position:${c.p},rotation:${c.r},anchor:${c.a},dimension:${c.m}}`;

/** 使った引数を記録する。セレクタの引数のうち、ここで式にするもの。残りは製品の選択に渡す。 */
const inlineArguments = new Set(["tag", "type", "scores", "distance", "limit", "sort"]);

class FunctionGenerator {
  private readonly packs: PackGenerator;
  private readonly id: string;
  private out: string[] = [];
  private names = 0;
  private li = 0;
  /** `return run` の中では、結果を変数に残す。 */
  private want: string | undefined;
  /** 分岐を作る行の、最後の失敗と、成功した分岐の有無を残す変数。報告は製品と同じく行ごとに 1 回。 */
  private failed: {last: string; ok: string} | undefined;

  constructor(packs: PackGenerator, id: string) { this.packs = packs; this.id = id; }

  private name(prefix: string): string { return `${prefix}${this.names++}`; }
  private emit(code: string): void { this.out.push(code); }

  body(lines: readonly {ir: CommandIR; encoded: string; number: number}[]): string {
    const context: Context = {e: "c.executor", p: "c.position", r: "c.rotation", a: "c.anchor", m: "c.dimension", whole: "c"};
    this.emit(`rt.start(${str(this.id)});`);
    for (const [index, {ir, encoded, number}] of lines.entries()) {
      this.li = this.packs.line(this.id, number, ir.source);
      if (index === 0) this.emit(`if(d>128)rt.deep(${this.li},d);`);
      this.emit(this.tick());
      const length = this.out.length;
      try {
        const kind = this.line(ir, context);
        this.packs.count(kind);
        if (kind !== "full") this.packs.keepIr(this.li, encoded);
      } catch (error) {
        if (!(error instanceof Unsupported)) throw error;
        if (ir.command?.name === "return") throw error;
        // ここまでに出したコードを捨てて、行ごと解釈する。
        this.out.length = length;
        this.packs.count("line", error.message);
        this.packs.keepIr(this.li, encoded);
        this.emit(`t=rt.line(${this.li},c,d);if(typeof t==="string")rt.fail(${this.li},t);`);
      }
    }
    return this.out.join("\n");
  }

  private tick(): string { return `if(++rt.n>=rt.next)rt.check(${this.li},d);`; }

  private line(ir: CommandIR, context: Context): LineKind {
    const {command} = ir;
    if (ir.macro) no("macro");
    if (!command) return no("condition without run");
    const rejection = staticExecuteRejection(ir);
    if (rejection) no(`rejected: ${rejection.kind}`);
    if (command.name === "return" && command.run) {
      const {run} = command;
      if (run.command?.name === "return") no("return run return");
      const target = run.command?.name === "function" ? run.command.nodes[0]?.value : undefined;
      if (target?.kind === "resource" && !target.tag && !this.packs.has(target.id)) no("return run of a missing function");
      let kind: LineKind = "full";
      // 自分の段を通ったあとで、残りの行を結果付きで動かす。
      this.steps(ir, context, inner => {
        const value = this.name("v"), outer = this.want;
        this.emit(`let ${value}="no execution targets";`);
        this.emit(this.tick());
        this.want = value;
        kind = this.line(run, inner);
        this.want = outer;
        // 関数が返した失敗は、その関数の行で報告してある。
        const quiet = run.command?.name === "function";
        this.emit(`return ${value}===undefined?"return fail":typeof ${value}==="string"?${quiet ? value : `rt.fail(${this.li},${value})`}:${value};`);
      });
      return kind;
    }
    let kind: LineKind = "full";
    this.steps(ir, context, (inner, stores) => { kind = this.terminal(ir, inner, stores); });
    return kind;
  }

  // ---- execute の段 ----

  /**
   * Java と同じく、すべての分岐の選択と条件を先に済ませてから、終端を順に動かす。段はどれも読むだけなので、
   * 段ごとではなく分岐ごとに回しても、できる分岐の並びは同じになる。
   */
  private steps(ir: CommandIR, start: Context, terminal: (context: Context, stores: readonly Store[]) => void): void {
    if (!ir.context.length) { terminal(start, []); return; }
    const label = this.name("L"), format = irTextFormat(ir), context = {...start};
    const {want} = this;
    const stores: Store[] = [];
    let loops = 0;
    const set = (changes: Partial<Context>) => { Object.assign(context, changes); context.whole = undefined; };
    /** 条件を満たさない分岐。 */
    const skip = (error = "condition failed") => `{${want ? `${want}=${str(error)};` : ""}${loops ? "continue" : `break ${label}`};}`;
    /** 行全体の失敗。 */
    const abort = (error: string) => `{${want ? `${want}=${error};` : `rt.fail(${this.li},${error});`}break ${label};}`;
    this.emit(`${label}:{`);
    const branches = ir.context.some(step => this.fansOut(step)) ? this.name("B") : undefined;
    if (branches) this.emit(`const ${branches}=[];`);

    /** 選択を 1 体に決める。`@s` は分岐を作らない。 */
    const each = (node: ParsedNode | undefined, use: (entity: string) => void) => {
      const selector = node?.value?.kind === "selector" ? node.value.selector : undefined;
      const entity = this.name("E");
      if (selector?.variable === "s" && this.inline(selector)) {
        this.emit(`const ${entity}=rt.entity(${context.e});if(!${entity}${this.filter(selector, entity, context, true)})${skip("no execution targets")}`);
        use(entity);
        return;
      }
      const list = this.name("l");
      this.emit(`const ${list}=${this.select(node, context)};if(typeof ${list}==="string")${abort(list)}`);
      this.emit(`${selector?.variable === "s" ? "" : `rt.fan(${list}.length,${this.li},d);`}for(const ${entity} of ${list}){`);
      loops++;
      use(entity);
    };
    const own = (prefix: string, value: string) => { const name = this.name(prefix); this.emit(`const ${name}=${value};`); return name; };

    for (const step of ir.context) {
      const [first, second] = step.nodes;
      switch (step.kind) {
        case "as": each(first, entity => { set({e: own("e", `${entity}.id`)}); }); break;
        case "at": each(first, entity => { set({p: own("p", `${entity}.position`), r: own("r", `${entity}.rotation`), m: own("m", `rt.dimension(${entity}.dimension)`)}); }); break;
        case "positioned":
          if (first?.name === "as") each(second, entity => { set({p: own("p", `${entity}.position`)}); });
          else set({p: own("p", `[${this.position(first, ir.source, context).join(",")}]`), a: `"feet"`});
          break;
        case "rotated":
          if (first?.name === "as") each(second, entity => { set({r: own("r", `${entity}.rotation`)}); });
          else {
            const value = first?.value;
            if (value?.kind !== "coordinates" || value.coordinates.length !== 2) return no("rotated");
            set({r: own("r", `[${value.coordinates.map(({kind, value}, i) => kind === "relative" ? `${context.r}[${i}]+${paren(value)}` : float(value)).join(",")}]`)});
          }
          break;
        case "align": {
          const axes = first?.value?.kind === "word" ? first.value.value : no("align");
          set({p: own("p", `[${[..."xyz"].map((axis, i) => axes.includes(axis) ? `Math.floor(${context.p}[${i}])` : `${context.p}[${i}]`).join(",")}]`)});
          break;
        }
        case "anchored": set({a: str(first?.value?.kind === "word" ? first.value.value : no("anchored"))}); break;
        case "if": case "unless": this.condition(step, ir, format, context, skip, abort); break;
        case "store": stores.push(this.store(step, context, skip, abort)); break;
        default: no(`execute ${step.kind}`);
      }
    }
    if (branches) {
      const fields = [contextExpression(context), ...stores.map(store => store.holders)];
      this.emit(`${branches}.push(${fields.length > 1 ? `[${fields.join(",")}]` : fields[0]});${"}".repeat(loops)}`);
      const x = this.name("x"), holders = stores.map(() => this.name("h"));
      const total = this.name("s"), succeeded = this.name("k");
      const last = this.name("f"), outer = this.failed;
      this.emit(want ? `let ${total}=0,${succeeded}=false;` : `let ${last},${succeeded}=false;`);
      this.failed = want ? undefined : {last, ok: succeeded};
      this.emit(`for(const ${fields.length > 1 ? `[${[x, ...holders].join(",")}]` : x} of ${branches}){`);
      terminal({e: `${x}.executor`, p: `${x}.position`, r: `${x}.rotation`, a: `${x}.anchor`, m: `${x}.dimension`, whole: x}, stores.map((store, i) => ({...store, holders: holders[i]!})));
      if (want) this.emit(`if(typeof ${want}==="number"){${total}+=${want};${succeeded}=true;}`);
      this.emit("}");
      this.failed = outer;
      this.emit(want ? `if(${branches}.length>1&&${succeeded})${want}=${total};` : `if(!${succeeded}&&typeof ${last}==="string")rt.fail(${this.li},${last});`);
    } else terminal(context, stores);
    this.emit("}");
  }

  private fansOut(step: ExecuteStep): boolean {
    const node = step.kind === "as" || step.kind === "at" ? step.nodes[0]
      : (step.kind === "positioned" || step.kind === "rotated") && step.nodes[0]?.name === "as" ? step.nodes[1] : undefined;
    return !!node && !(node.value?.kind === "selector" && node.value.selector.variable === "s" && this.inline(node.value.selector));
  }

  private condition(step: ExecuteStep, ir: CommandIR, format: string, context: Context, skip: (error?: string) => string, abort: (error: string) => string): void {
    const [kind, second, third, fourth, fifth, sixth] = step.nodes, wanted = step.kind === "if";
    const need = (test: string) => { this.emit(`if(${wanted ? `!(${test})` : test})${skip()}`); };
    switch (kind?.name) {
      case "score": {
        const objective = word(third), left = this.holder(second, context, skip, abort);
        const unknown = (value: string, name: string) => `if(${value}===undefined&&rt.noObjective(${this.li},${str(name)}))${skip()}`;
        const a = this.name("a");
        this.emit(`const ${a}=S.get(${left},${str(objective)});`);
        if (fourth?.name === "matches" && fifth?.value?.kind === "range") {
          this.emit(unknown(a, objective));
          need(`${a}!==undefined${inRange(a, fifth.value.range)}`);
          return;
        }
        const operator = {"=": "===", "<": "<", "<=": "<=", ">": ">", ">=": ">="}[fourth?.name ?? ""] ?? no("score comparison");
        const other = word(sixth), right = this.holder(fifth, context, skip, abort), b = this.name("b");
        this.emit(`const ${b}=S.get(${right},${str(other)});${unknown(a, objective)}${unknown(b, other)}`);
        need(`${a}!==undefined&&${b}!==undefined&&${a}${operator}${b}`);
        return;
      }
      case "entity": {
        const selector = second?.value?.kind === "selector" ? second.value.selector : undefined;
        if (selector?.variable === "s" && this.inline(selector)) {
          const entity = this.name("E");
          this.emit(`const ${entity}=rt.entity(${context.e});`);
          need(`${entity}${this.filter(selector, entity, context)}`);
          return;
        }
        const list = this.name("l");
        this.emit(`const ${list}=${this.select(second, context)};if(typeof ${list}==="string")${abort(list)}`);
        need(`${list}.length`);
        return;
      }
      case "data": {
        if (fourth?.value?.kind !== "nbtPath") return no("if data path");
        const {path} = fourth.value;
        if (second?.name === "storage" && third?.value?.kind === "resource") {
          need(this.storageTest(third.value.id, path));
          return;
        }
        if (second?.name !== "entity") return no(`if data ${second?.name}`);
        const entity = this.one(third, context, abort), values = this.name("w");
        this.emit(`const ${values}=rt.entityPath(${entity},${this.packs.constant(path)},${str(format)});if(typeof ${values}==="string")${abort(values)}`);
        need(`${values}.length`);
        return;
      }
      case "block": {
        const block = third?.value;
        if (block?.kind !== "block" || block.nbt) return no("if block with NBT");
        const matched = this.name("w"), at = `[${this.position(second, ir.source, context).map(value => `Math.floor(${value})`).join(",")}]`;
        // チェーンから呼ばれたときは、チェーンが対応を持つ条件だけを BE の条件に渡す（execute-steps.ts の withNativeBlockCondition）。
        const query = str(nativeBlockConditionSource(step, ir.source));
        const native = `rt.chain&&rt.delegated(${query})?rt.nativeBlock(${query},${contextExpression(context)},${wanted},${this.li}):`;
        if (block.bedrockPredicate) {
          this.emit(`const ${matched}=${native}H.matchBlock(${context.m},${at},${this.packs.constant(block.bedrockPredicate)});if(${matched}===undefined)${abort(str("block position not loaded"))}`);
        } else this.emit(`const ${matched}=${native}rt.block(${context.m},${at},${this.packs.constant({id: block.id, tag: block.tag, states: block.states})});if(typeof ${matched}==="string")${abort(matched)}`);
        need(matched);
        return;
      }
      case "dimension": {
        const target = second?.value?.kind === "resource" && !second.value.tag ? second.value.id : no("if dimension");
        need(`${context.m}===${str(dimensionId(target))}`);
        return;
      }
      default: no(`if ${kind?.name}`);
    }
  }

  /** 最上位の compound への `{key:値}` と、キーだけのパスは、式にする。残りは製品のパスの評価に渡す。 */
  private storageTest(id: string, path: readonly NbtPathNode[]): string {
    const root = `G.get(${str(id)})`, [node] = path;
    if (path.length === 1 && node?.kind === "key") return `${root}.value.has(${str(node.key)})`;
    if (path.length === 1 && node?.kind === "filter" && node.compound && node.filter.type === "compound" && node.filter.value.size === 1) {
      const [[key, tag]] = node.filter.value as unknown as [[string, {type: string; value: unknown}]];
      if (["byte", "short", "int", "string"].includes(tag.type)) return `(t=${root}.value.get(${str(key)}),t!==undefined&&t.type===${str(tag.type)}&&t.value===${literal(tag.value)})`;
    }
    return `rt.path(${root},${this.packs.constant(path)}).length`;
  }

  private store(step: ExecuteStep, context: Context, skip: (error?: string) => string, abort: (error: string) => string): Store {
    const [mode, kind, target, objective] = step.nodes;
    if (kind?.name !== "score") return no(`store ${kind?.name}`);
    const key = word(objective), holders = this.name("h");
    this.emit(`if(!S.objectives.has(${str(key)}))${abort(str("unknown objective"))}`);
    const value = target?.value;
    if (value?.kind === "name" && value.value !== "*") this.emit(`const ${holders}=${this.packs.constant([value.value])};`);
    else if (value?.kind === "selector") {
      const list = this.name("l");
      this.emit(`const ${list}=${this.select(target, context)};if(typeof ${list}==="string")${abort(list)}if(!${list}.length)${skip("no execution targets")}const ${holders}=${list}.map(rt.holder);`);
    } else no("store holder");
    return {holders, key, success: mode?.name === "success"};
  }

  // ---- 終端 ----

  private terminal(ir: CommandIR, context: Context, stores: readonly Store[]): LineKind {
    const command = ir.command!;
    if (command.name === "return") {
      if (stores.length || this.want) return no("return behind store");
      const value = command.nodes[0]?.value;
      this.emit(value?.kind === "number" ? `return ${float(value.value)};` : command.nodes[0]?.name === "fail" ? `return "return fail";` : no("return"));
      return "full";
    }
    const [kind, value, quiet] = this.value(ir, context);
    const result = this.want ?? (stores.length ? this.name("v") : undefined);
    if (!result) {
      this.emit(quiet && !this.failed ? `${value};` : `t=${value};${this.report("t", quiet)}`);
      return kind;
    }
    this.emit(`${this.want ? "" : "let "}${result}=${value};`);
    if (!this.want) this.emit(this.report(result, quiet));
    // Java は後ろの store から書く。結果を返さない関数では書かない。
    if (stores.length) this.emit(`if(${result}!==undefined){${[...stores].reverse().map(({holders, key, success}) =>
      `for(const h of ${holders})S.set(h,${str(key)},typeof ${result}==="number"?${success ? "1" : result}:0);`).join("")}}`);
    return kind;
  }

  /** 終端の失敗の報告。分岐を作る行では、結果を残すだけにする。関数が返した失敗は、その関数の行で報告してある。 */
  private report(result: string, quiet?: true): string {
    if (!this.failed) return quiet ? "" : `if(typeof ${result}==="string")rt.fail(${this.li},${result});`;
    const {last, ok} = this.failed;
    return `${quiet ? "" : `${last}=${result};`}if(typeof ${result}==="number")${ok}=true;`;
  }

  /** 終端の値の式。`quiet` は、失敗を呼び出し先の行で報告するもの。 */
  private value(ir: CommandIR, context: Context): [kind: LineKind, expression: string, quiet?: true] {
    const command = ir.command!, {nodes} = command, whole = contextExpression(context);
    if (command.name === "function") {
      const target = nodes[0]?.value;
      if (target?.kind === "resource" && !target.tag && nodes.length === 1 && this.packs.has(target.id)) {
        return ["full", this.packs.call(target.id, whole), true];
      }
      return ["term", `rt.term(${this.li},${whole},d)`];
    }
    const direct = command.name === "scoreboard" ? this.scoreboard(nodes, context)
      : command.name === "data" ? this.data(ir, nodes, context) : undefined;
    if (direct) return ["full", direct];
    const route = terminalRoute(ir);
    if (route.kind === "family") return ["family", `rt.family(${this.li},${whole},d)`];
    const block = nodes[1]?.value;
    if (route.kind === "world" && ["setblock", "fill", "clone", "tag", "particle", "playsound"].includes(command.name)
      && !(block?.kind === "block" && (block.sign || block.container)) && !lecternPlacement(command)) {
      return ["native", `rt.native(${this.li},${whole},d)`];
    }
    return ["term", `rt.term(${this.li},${whole},d)`];
  }

  private scoreboard(nodes: readonly ParsedNode[], context: Context): string | undefined {
    const [group, operation, target, objective, fifth, source, sourceObjective] = nodes;
    if (group?.name !== "players") return;
    const holder = this.simpleHolder(target, context);
    if (!holder || objective?.value?.kind !== "word") return;
    const key = str(objective.value.value);
    const guard = (needed: readonly (string | undefined)[], body: string) => {
      const missing = needed.filter(name => name?.startsWith("rt."));
      return missing.length ? `(${missing.map((name, i) => `(${i ? "y" : "z"}=${name})===undefined`).join("||")})?"no execution targets":${body}` : body;
    };
    const local = (name: string, variable: string) => name.startsWith("rt.") ? variable : name;
    const holderName = local(holder, "z");
    switch (operation?.name) {
      case "set": case "add": case "remove": {
        if (fifth?.value?.kind !== "number") return;
        const amount = float(fifth.value.value);
        return guard([holder], operation.name === "set" ? `S.set(${holderName},${key},${amount})?${amount}:"score set failed"`
          : `S.change(${holderName},${key},${amount},${operation.name === "remove"})??"score change failed"`);
      }
      case "get": return guard([holder], `S.get(${holderName},${key})??"score missing"`);
      case "operation": {
        const from = this.simpleHolder(source, context);
        if (!from || fifth?.value?.kind !== "word" || sourceObjective?.value?.kind !== "word") return;
        // 両方が @s のときは、同じ変数で足りる。
        const second = from === holder ? holderName : holder.startsWith("rt.") ? local(from, "y") : local(from, "z");
        return guard(from === holder ? [holder] : [holder, from], `S.operation(${holderName},${key},${str(fifth.value.value)},${second},${str(sourceObjective.value.value)})??"score operation failed"`);
      }
    }
  }

  private data(ir: CommandIR, nodes: readonly ParsedNode[], context: Context): string | undefined {
    const [operation, kind, target, path] = nodes;
    if (kind?.name === "storage" && target?.value?.kind === "resource") {
      const {id} = target.value, value = nodes[6]?.value;
      if (operation?.name === "get" && path?.value?.kind === "nbtPath") {
        const scale = nodes[4]?.value?.kind === "number" ? float(nodes[4].value.value) : "undefined";
        return `rt.dataGet(rt.path(G.get(${str(id)}),${this.packs.constant(path.value.path)}),${scale},"expected one value")`;
      }
      if (operation?.name === "modify" && path?.value?.kind === "nbtPath" && nodes[4]?.name === "set" && nodes[5]?.name === "value" && value?.kind === "nbt" && nodes.length === 7) {
        const [node] = path.value.path, tag = value.value;
        if (path.value.path.length === 1 && node?.kind === "key" && (tag.type === "byte" || tag.type === "int" || tag.type === "string")) {
          return `rt.setKey(${str(id)},${str(node.key)},${str(tag.type)},${literal(tag.value)})`;
        }
        return `rt.setStorage(${str(id)},${this.packs.constant(path.value.path)},${this.packs.constant(tag)})`;
      }
    }
    if (kind?.name === "entity" && operation?.name === "get" && path?.value?.kind === "nbtPath" && terminalRoute(ir).kind === "family") {
      const selector = target?.value?.kind === "selector" ? target.value.selector : undefined;
      if (selector?.variable !== "s" || selector.arguments.length) return;
      const scale = nodes[4]?.value?.kind === "number" ? float(nodes[4].value.value) : "undefined";
      return `(z=rt.entity(${context.e}))===undefined?"no entity was found":rt.dataGet(rt.entityPath(z,${this.packs.constant(path.value.path)},${str(irTextFormat(ir))}),${scale},"no elements match the path")`;
    }
    return;
  }

  // ---- 部品 ----

  /** 1 つに決まる保持者の式。名前か、引数のない `@s`（`rt.self(…)` は、いなければ undefined）。 */
  private simpleHolder(node: ParsedNode | undefined, context: Context): string | undefined {
    const value = node?.value;
    if (value?.kind === "name") return value.value === "*" ? undefined : str(value.value);
    if (value?.kind === "selector" && value.selector.variable === "s" && !value.selector.arguments.length) return `rt.self(${context.e})`;
    return;
  }
  /** 条件の保持者。1 つに決まらなければ行を失敗させる。 */
  private holder(node: ParsedNode | undefined, context: Context, skip: (error?: string) => string, abort: (error: string) => string): string {
    const simple = this.simpleHolder(node, context);
    if (simple && !simple.startsWith("rt.")) return simple;
    const name = this.name("h");
    if (simple) this.emit(`const ${name}=${simple};if(${name}===undefined)${skip("no execution targets")}`);
    else {
      const list = this.name("l");
      this.emit(`const ${list}=${this.select(node, context)};if(typeof ${list}==="string")${abort(list)}if(!${list}.length)${skip("no execution targets")}if(${list}.length>1)${abort(str("expected one score holder"))}const ${name}=rt.holder(${list}[0]);`);
    }
    return name;
  }
  private one(node: ParsedNode | undefined, context: Context, abort: (error: string) => string): string {
    const entity = this.name("E"), selector = node?.value?.kind === "selector" ? node.value.selector : undefined;
    if (selector?.variable === "s" && !selector.arguments.length) {
      this.emit(`const ${entity}=rt.entity(${context.e});if(!${entity})${abort(str("no entity was found"))}`);
      return entity;
    }
    const list = this.name("l");
    this.emit(`const ${list}=${this.select(node, context)};if(typeof ${list}==="string")${abort(list)}if(${list}.length!==1)${abort(`${list}.length?"only one entity is allowed":"no entity was found"`)}const ${entity}=${list}[0];`);
    return entity;
  }

  private inline(selector: EntitySelector): boolean {
    return selector.arguments.every(({key, value}) => inlineArguments.has(key) && !(value.kind === "resource" && value.tag))
      && (selector.variable !== "s" || !selector.arguments.some(({key}) => key === "sort" || key === "limit"));
  }

  /** エンティティのリスト（または失敗の文字列）の式。 */
  private select(node: ParsedNode | undefined, context: Context): string {
    const target = entityTarget(node?.value);
    if (!target) return no("selector");
    if (target.kind !== "selector" || !this.inline(target.selector)) return `rt.select(${contextExpression(context)},${this.packs.constant(target)})`;
    const {selector} = target, args = selector.arguments, {variable} = selector;
    if (variable === "s") {
      const entity = `rt.entity(${context.e})`;
      return args.length ? `(z=${entity},z${this.filter(selector, "z", context)}?[z]:[])` : `((z=${entity})?[z]:[])`;
    }
    const tags = args.flatMap(({key, value, negated}) => key === "tag" && value.kind === "string" && value.value && !negated ? [value.value] : []);
    const without = args.flatMap(({key, value, negated}) => key === "tag" && value.kind === "string" && value.value && negated ? [value.value] : []);
    const type = args.flatMap(({key, value, negated}) => key === "type" && value.kind === "resource" && !negated ? [value.id] : [])[0];
    const onlyPlayers = ["a", "p", "r"].includes(variable), players = onlyPlayers || type === "minecraft:player";
    const hint = players || tags.length || without.length || type !== undefined ? this.packs.constant({tags, playersOnly: players, ...(type !== undefined && !players && {type}), ...(without.length && {without})}) : "";
    const limitArgument = args.find(({key}) => key === "limit")?.value, sortArgument = args.find(({key}) => key === "sort")?.value;
    const limit = limitArgument?.kind === "number" ? limitArgument.value : ["p", "r", "n"].includes(variable) ? 1 : Infinity;
    const sort = sortArgument?.kind === "string" ? sortArgument.value : variable === "p" || variable === "n" ? "nearest" : variable === "r" ? "random" : "arbitrary";
    if (sort === "random") return `rt.select(${contextExpression(context)},${this.packs.constant(target)})`;
    const filter = `${onlyPlayers ? `&&E.type==="minecraft:player"` : ""}${this.filter(selector, "E", context)}`;
    const list = `H.entities(${hint})${filter ? `.filter(E=>${filter.slice(2)})` : ""}`;
    if (sort !== "arbitrary") return `rt.sorted(${filter ? list : `[...${list}]`},${context.p},${sort === "nearest" ? 1 : -1},${limit})`;
    return limit === Infinity ? list : `${list}.slice(0,${limit})`;
  }

  /** `&&…` の並び（`negate` では `||!(…)`）。引数がなければ空。 */
  private filter(selector: EntitySelector, entity: string, context: Context, negate = false): string {
    const tests = selector.arguments.flatMap(({key, value, negated}): string[] => {
      const test = (code: string) => [negated ? `!(${code})` : code];
      if (key === "type" && value.kind === "resource") return test(`${entity}.type===${str(value.id)}`);
      if (key === "tag" && value.kind === "string") return test(value.value ? `${entity}.tags.includes(${str(value.value)})` : `!${entity}.tags.length`);
      if (key === "scores" && value.kind === "scores") return Object.entries(value.scores).map(([objective, range]) =>
        `(t=S.get(rt.holder(${entity}),${str(objective)}),t!==undefined${inRange("t", range)})`);
      if (key === "distance" && value.kind === "range") {
        return [`${selector.variable === "s" ? "" : `rt.dimension(${entity}.dimension)===${context.m}&&`}(t=Math.sqrt(rt.distance(${entity},${context.p})),true${inRange("t", value.range)})`];
      }
      return [];
    });
    if (!tests.length) return "";
    return negate ? `||!(${tests.join("&&")})` : `&&${tests.join("&&")}`;
  }

  private position(node: ParsedNode | undefined, source: string, context: Context): string[] {
    const value = node?.value;
    if (value?.kind !== "coordinates" || value.coordinates.length !== 3 || value.coordinates[0]!.kind === "local") return no("local or unknown coordinates");
    const tokens = source.slice(node!.start, node!.end).split(" ");
    return value.coordinates.map(({kind, value}, i) => kind === "relative" ? `${context.p}[${i}]${value ? `+${paren(value)}` : ""}`
      // Java は、小数点のない vec3 の X・Z をブロックの中央にする（position.ts の resolvePosition と同じ）。
      : float(value + (node!.parser === "minecraft:vec3" && i !== 1 && /^-?\d+$/.test(tokens[i] ?? "") ? 0.5 : 0)));
  }
}

interface Store { holders: string; key: string; success: boolean }
const paren = (value: number): string => value < 0 || Object.is(value, -0) ? `(${float(value)})` : float(value);
const word = (node: ParsedNode | undefined): string => node?.value?.kind === "word" ? node.value.value : no("objective");
const inRange = (value: string, {min, max}: Range): string => min !== undefined && min === max ? `&&${value}===${float(min)}`
  : `${min === undefined ? "" : `&&${value}>=${float(min)}`}${max === undefined ? "" : `&&${value}<=${float(max)}`}`;

class PackGenerator {
  readonly kinds: Record<LineKind, number> = {full: 0, native: 0, family: 0, term: 0, line: 0};
  readonly reasons: Record<string, number> = {};
  private readonly known: ReadonlySet<string>;
  private refused: ReadonlySet<string>;
  private readonly constants = new Map<string, string>();
  private readonly indexes = new Map<string, number>();
  readonly ids: string[] = [];
  readonly lines: [number, number, string, 1?][] = [];

  constructor(known: ReadonlySet<string>, refused: ReadonlySet<string>) { this.known = known; this.refused = refused; }
  has(id: string): boolean { return this.known.has(id); }
  index(id: string): number {
    let index = this.indexes.get(id);
    if (index === undefined) { this.indexes.set(id, index = this.ids.length); this.ids.push(id); }
    return index;
  }
  call(id: string, context: string): string {
    return this.refused.has(id) ? `rt.call(${str(id)},${context},d+1)` : `F${this.index(id)}(${context},d+1)`;
  }
  line(id: string, number: number, source: string): number { return this.lines.push([this.index(id), number, source]) - 1; }
  keepIr(li: number, encoded: string): void { this.lines[li] = [this.lines[li]![0], this.lines[li]![1], encoded, 1]; }
  count(kind: LineKind, reason?: string): void { this.kinds[kind]++; if (reason) this.reasons[reason] = (this.reasons[reason] ?? 0) + 1; }
  /** 同じ値は 1 つだけ作る。IR と同じく、実行中に書き換えない。 */
  constant(value: unknown): string {
    const text = literal(value);
    let name = this.constants.get(text);
    if (!name) this.constants.set(text, name = `K${this.constants.size}`);
    return name;
  }
  constantsCode(): string { return [...this.constants].map(([text, name]) => `const ${name}=${text};`).join("\n"); }
}

/** 変換したデータパックの関数を、1 本ずつ JS の関数にする。後のパックの関数が前のパックのものを置き換える。 */
export function generateFunctions(packs: Datapacks["packs"]): Generated {
  const decoded = new Map<string, {ir: CommandIR; encoded: string; number: number}[]>();
  for (const pack of packs) for (const [id, lines] of Object.entries(pack.functions)) {
    const jumps = new Map(pack.functionLines?.[id] ?? []);
    let number = 0;
    decoded.set(id, lines.map((encoded, index) => {
      const read = deserializeCommandIR(encoded);
      if (!read.ok) throw Error(`${id}: ${read.diagnostic}`);
      number = jumps.get(index) ?? number + 1;
      return {ir: read.document.ir, encoded, number};
    }));
  }
  const known = new Set(decoded.keys()), refused = new Map<string, string>();
  // マクロの行と、生成できない return は、関数ごと解釈に残す。それを呼ぶ側のコードが変わるので、決まるまで繰り返す。
  for (const [id, lines] of decoded) if (lines.some(({ir}) => ir.macro)) refused.set(id, "macro");
  for (;;) {
    const pack = new PackGenerator(known, new Set(refused.keys())), bodies: string[] = [], before = refused.size;
    for (const [id, lines] of decoded) {
      if (refused.has(id)) continue;
      const index = pack.index(id);
      try { bodies.push(`const F${index}=(c,d)=>{let t,z,y;\n${new FunctionGenerator(pack, id).body(lines)}\n};`); }
      catch (error) {
        if (!(error instanceof Unsupported)) throw error;
        refused.set(id, error.message);
      }
    }
    if (refused.size > before) continue;
    const names = pack.ids.flatMap((id, i) => refused.has(id) ? [] : [`${str(id)}:F${i}`]);
    return {
      code: `// 生成したもの（poc/generated-functions/generate.ts）\nexport const ids=${str(pack.ids)};\nexport const lines=${str(pack.lines)};\n${pack.constantsCode()}\nexport const make=rt=>{const H=rt.state.host,S=rt.state.scores,G=rt.state.storage;\n${bodies.join("\n")}\nreturn {${names.join(",")}};};\n`,
      kinds: pack.kinds, reasons: pack.reasons, functions: names.length,
      refused: [...refused].map(([id, reason]) => ({id, reason, lines: decoded.get(id)!.length})),
    };
  }
}
