// 関数の制御フロー・マクロ・schedule を使う小さなデータパックと、それを呼ぶ命令の列を seed から作る（#1598）。
// 同じ seed と番号からは同じ列ができる。列ごとに名前空間を分けるので、全部の列を 1 つのパックに入れて流せる。
import { Random } from "./command-fuzz-generate.ts";

export type ProgramKind = "control" | "macro" | "schedule";
export interface FuzzProgram {
  index: number;
  kind: ProgramKind;
  /** 名前空間。関数は `<ns>:f0`…、storage は `<ns>:s`。 */
  ns: string;
  /** 読み書きするスコアの保持者（目的変数は `f`）。 */
  holders: string[];
  functions: Record<string, string[]>;
  tags: Record<string, (string | { id: string; required: boolean })[]>;
  /** `init` の後に 1 つずつ流す命令。schedule の列では 1 つごとに 1 tick 進める。 */
  commands: string[];
}

/** 呼び出しのたびに流し、残りの呼び出し回数と記録を戻す関数。 */
export const RESET = "reset";
export const INIT = "init";
/** 1 つの命令から本体まで動く関数の数の上限。どの関数も自由に再帰してよいよう、関数の先頭で数える。 */
export const FUEL = 12;

const INTS = [0, 1, -1, 2, 3, 5, -7, 100, 2147483647, -2147483648];
const RANGES = ["0", "1", "0..", "1..", "..0", "..5", "2..4", "-7..-1"];
const RETURNS = ["0", "1", "-1", "7", "2147483647", "-2147483648"];
const PATHS = ["out", "out.a", "out.b", "out.l[0]", "out.l[]", "out.z", "args.n", "args.v"];
const TYPES = ["byte", "short", "int", "long", "float", "double"];
/** Java が読み込みの時点で拒む見込みの行。関数ごと、参照するタグごと消える。 */
const BROKEN = ["scoreboard players set #a f", "return", "retrun 1", "function", "$data get storage fz:s a", "$return $(a-b)", "$return $(n", "$return $()", "execute if function fz:f0", "return 1 2", "return run"];
const STRINGS = ["a", "b", "l", "x y", " x", "x ", "", 'q"q', "q'q", "back\\slash", "é日", "1", "0", "a.b", "}", "]", "a b c", "$(n)", "#a", "true", "1b", "{a:1}", "z:", "run"];
const NUMBERS = ["0", "1", "5", "-3", "2147483647", "3b", "-1b", "300s", "9223372036854775807L", "4L", "1.5f", "2.0f", "0.1f", "0.1d", "3.0d", "-2.5d", "1e10d", "1.0E-5d", "123456789.125d", "true"];
const VALUES = ["{}", "{a:1}", '{a:"x y",b:[1,2]}', "[]", "[1,2,3]", '["a","b c"]', "[{a:1b},{a:2b}]", "[I;1,2]", "[B;1b]", "[L;3L]", "{'k y':1.5f}", "[1,\"x\"]"];

const quote = (text: string): string => `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

class Writer {
  private readonly r: Random;
  private readonly ns: string;
  private readonly kind: ProgramKind;
  private readonly names: readonly string[];
  /** 本体を作っている関数の番号。 */
  private current = -1;
  constructor(r: Random, ns: string, kind: ProgramKind, names: readonly string[]) {
    this.r = r;
    this.ns = ns;
    this.kind = kind;
    this.names = names;
  }

  private score(): string { return this.r.pick(["#a", "#b", "#c", "#d"]) + this.ns.slice(2); }

  /** 呼ぶ先。後ろの関数を選びやすくして、再帰だけで回数を使い切らないようにする。 */
  private target(): string {
    const { r, ns, names } = this, roll = r.next();
    if (roll < 0.05) return `${ns}:none`;
    if (roll < 0.1) return `${ns}:broken`;
    if (roll < 0.25) return `#${ns}:${r.pick(["t0", "t1", "t2"])}`;
    const later = names.slice(this.current + 1);
    return `${ns}:${later.length && r.chance(0.7) ? r.pick(later) : r.pick(names)}`;
  }

  /** マクロの引数。`hole` なら、受け取った引数を穴のまま渡す。`extra` は中に足す項目。 */
  compound(hole = false, ...extra: string[]): string {
    const { r } = this, fields: string[] = [];
    const add = (key: string, make: () => string) => { if (!r.chance(0.06)) fields.push(`${key}:${make()}`); };
    const held = (template: string, make: () => string) => hole && r.chance(0.6) ? template : make();
    add("n", () => held("$(n)", () => r.chance(0.07) ? quote(r.pick(STRINGS)) : r.pick(NUMBERS)));
    add("s", () => held(r.pick(['"$(s)"', "'$(s)'"]), () => quote(r.pick(STRINGS))));
    add("v", () => held("$(v)", () => r.pick([r.pick(VALUES), r.pick(NUMBERS), quote(r.pick(STRINGS))])));
    add("k", () => held('"$(k)"', () => quote(r.chance(0.85) ? r.pick(["a", "b", "l", "z", "l[0]"]) : r.pick(STRINGS))));
    add("f", () => held('"$(f)"', () => quote(r.chance(0.92) ? r.pick(this.names) : r.pick(["none", "broken", "F 0", ""]))));
    add("i", () => held("$(i)", () => String(r.pick([0, 1, 2, 5, -1, 100]))));
    return `{${[...fields, ...extra].join(",")}}`;
  }

  private args(hole: boolean): string {
    if (this.kind !== "macro") return this.r.chance(0.03) ? ` ${this.compound()}` : "";
    const roll = this.r.next();
    if (roll < 0.1) return "";
    if (roll < 0.6) return ` ${this.compound(hole)}`;
    return ` with storage ${this.ns}:s${this.r.pick([" args", " args", " args", " args.sub", " args.list[0]", " args.list[-1]", " args.list[]", " args.none", " args.n", ""])}`;
  }

  call(hole = false): string {
    return `function ${this.target()}${this.args(hole)}`;
  }

  private store(): string {
    const { r } = this, what = r.pick(["result", "success"]);
    return r.chance(0.65) ? `store ${what} score ${this.score()} f` : `store ${what} storage ${this.ns}:s ${r.pick(["out.a", "out.b", "out.l[0]", "out.r"])} ${r.pick(TYPES)} ${r.pick(["1", "1", "0.5", "-2"])}`;
  }

  private condition(): string {
    const { r } = this, mode = r.pick(["if", "if", "unless"]);
    const roll = r.next();
    if (roll < 0.6) return `${mode} function ${this.target()}`;
    if (roll < 0.9) return `${mode} score ${this.score()} f matches ${r.pick(RANGES)}`;
    return `${mode} data storage ${this.ns}:s ${r.pick(PATHS)}`;
  }

  /** 関数の外の状態を書き換えるか読むだけの命令。失敗するものも混ぜる。 */
  private plain(): string {
    const { r } = this;
    return r.pick([
      () => `scoreboard players set ${this.score()} f ${r.pick(INTS)}`,
      () => `scoreboard players add ${this.score()} f ${r.int(0, 3)}`,
      () => `scoreboard players operation ${this.score()} f ${r.pick(["=", "+=", "-=", "><"])} ${this.score()} f`,
      () => `scoreboard players get ${this.score()} f`,
      () => `scoreboard players reset ${this.score()} f`,
      () => `data get storage ${this.ns}:s ${r.pick(PATHS)}`,
      () => `data modify storage ${this.ns}:s out.b set value ${r.pick(INTS)}`,
      () => `data remove storage ${this.ns}:s ${r.pick(["out.a", "out.b"])}`,
    ])();
  }

  private schedule(): string {
    const { r } = this;
    if (r.chance(0.2)) return `schedule clear ${this.ns}:${r.pick([...this.names, "none"])}`;
    return `schedule function ${this.target()} ${r.pick(["1", "1t", "2t", "2t", "3", "0.1s", "4t", "0"])}${r.pick(["", " append", " append", " replace"])}`;
  }

  /** `run` の先に書ける命令。 */
  command(depth = 2): string {
    const { r } = this, roll = r.next();
    if (this.kind === "schedule" && r.chance(0.35)) return this.schedule();
    if (roll < 0.4) return this.call();
    if (roll < 0.52) return `return ${r.pick(RETURNS)}`;
    if (roll < 0.57) return "return fail";
    if (roll < 0.72 && depth) return `return run ${this.command(depth - 1)}`;
    if (roll < 0.85 && depth) return this.execute(depth - 1);
    return this.plain();
  }

  execute(depth: number): string {
    const { r } = this, steps = Array.from({ length: r.pick([1, 1, 2, 2, 3]) }, () => r.chance(0.5) ? this.store() : this.condition());
    // 末尾が score か data の条件なら、`run` を省いても書ける
    if (/^(?:if|unless) (?:score|data)/.test(steps.at(-1)!) && r.chance(0.3)) return `execute ${steps.join(" ")}`;
    return `execute ${steps.join(" ")} run ${this.command(depth)}`;
  }

  /** 関数の行。後ろの行も動くように、条件のない return は減らす。 */
  private line(): string {
    const { r } = this;
    if (r.chance(0.5)) return this.execute(2);
    const command = this.command();
    return command.startsWith("return") && r.chance(0.75) ? this.call() : command;
  }

  private macroLine(): string {
    const { r } = this, s = `${this.ns}:s`, holder = this.score();
    // 命令の語に入る穴。変換できないと分かっている形なので、少しだけ混ぜる
    if (r.chance(0.02)) return `$${r.pick(["$(s) 1", "return $(s) $(n)", "execute $(s) run return 1", `data modify storage ${s} out.a $(s) value 1`, "scoreboard players $(s)"])}`;
    return `$${r.pick([
      () => `data modify storage ${s} out.$(k) set value $(v)`,
      () => `data modify storage ${s} out.a set value ${r.pick(['"$(s)"', "'$(s)'", "$(v)", "$(n)", "$(s)", "[$(n),$(n)]", "{x:$(v),$(k):1}", '["$(s)",\'$(v)\']', "$(i)b", "-$(i)", "$(n)$(i)"])}`,
      () => `data modify storage ${s} log append value "$(${r.pick(["s", "n", "v", "k", "i"])})-$(${r.pick(["n", "i"])})"`,
      () => `data get storage ${s} ${r.pick(["out.$(k)", "$(k)", "args.$(k)"])}${r.pick(["", " $(n)", " $(i)"])}`,
      () => `execute ${r.pick(["if", "unless"])} data storage ${s} ${r.pick(["out.$(k)", "out{a:$(v)}", "args{n:$(n)}", 'args{s:"$(s)"}', "out.l[$(i)]"])} run ${this.command(1)}`,
      () => `scoreboard players ${r.pick(["set", "set", "add"])} ${holder} f $(${r.pick(["n", "i", "i"])})`,
      () => `scoreboard players set #$(k)${this.ns.slice(2)} f 4`,
      () => `scoreboard players operation ${holder} f $(${r.pick(["s", "k"])}) ${this.score()} f`,
      () => `execute if score ${holder} f matches ${r.pick(["$(n)", "$(i)..", "..$(i)", "$(s)"])} run ${this.command(1)}`,
      () => `execute store result storage ${s} out.$(k) ${r.pick(["int", "double", "byte"])} $(${r.pick(["n", "i"])}) run ${this.command(1)}`,
      () => `return $(${r.pick(["n", "i", "i"])})`,
      () => `return run ${this.call(true)}`,
      () => `function ${this.ns}:$(f)${r.pick(["", ` ${this.compound(true)}`, ` with storage ${s} args`])}`,
      () => `function ${this.ns}:${r.pick(this.names)} ${this.compound(true)}`,
      () => `function ${this.ns}:$(f) $(v)`,
      () => `function ${this.ns}:${r.pick(this.names)} with storage ${s} ${r.pick(["$(k)", "args.$(k)", "args"])}`,
      () => `execute ${r.pick(["if", "unless"])} function ${this.ns}:$(f) run ${this.command(1)}`,
      () => `return run execute if function ${this.ns}:$(f) run return $(i)`,
    ])()}`;
  }

  body(name: string): string[] {
    this.current = this.names.indexOf(name);
    const { r, ns } = this, mark = (n: string) => `data modify storage ${ns}:s log append value "${n}"`;
    const lines = [
      `scoreboard players remove #fuel${ns.slice(2)} f 1`,
      `execute if score #fuel${ns.slice(2)} f matches ..-1 run return ${r.pick(["0", "1", "fail"])}`,
      mark(name),
    ];
    for (let i = r.int(1, 5); i > 0; i--) {
      lines.push(this.kind === "macro" && r.chance(0.55) ? this.macroLine() : this.line());
      if (r.chance(0.5)) lines.push(mark(`${name}.${lines.length + 1}`));
    }
    if (r.chance(0.3)) lines.push(`return ${r.pick(RETURNS)}`);
    return lines;
  }

  /** 列の中で直接流す命令。関数を必ず呼ぶ。 */
  step(): string {
    this.current = -1;
    const { r } = this;
    if (r.chance(0.6)) return this.call();
    return r.pick([() => `return run ${this.call()}`, () => `execute ${this.condition()} run ${this.call()}`, () => `execute ${r.pick(["if", "unless"])} function ${this.target()} run ${this.plain()}`])();
  }
}

export function generateProgram(seed: number, index: number, length = 5): FuzzProgram {
  const r = new Random(seed ^ 0x1598, index), ns = `fz${index}`;
  const roll = r.next(), kind: ProgramKind = roll < 0.4 ? "control" : roll < 0.85 ? "macro" : "schedule";
  const names = Array.from({ length: r.int(2, 4) }, (_, i) => `f${i}`);
  const writer = new Writer(r, ns, kind, names);
  const functions: Record<string, string[]> = {};
  for (const name of names) functions[name] = writer.body(name);
  functions.broken = [`data modify storage ${ns}:s log append value "broken"`, r.pick(BROKEN)];
  const holders = ["#a", "#b", "#c", "#d"].map(name => name + index);
  functions[INIT] = [
`data merge storage ${ns}:s {args:${writer.compound(false, `sub:${writer.compound()}`, `list:[${writer.compound()},${writer.compound()}]`)},out:{a:1,b:${r.pick(INTS)},l:[${r.pick(INTS)},2]},log:[]}`,
    // 4 人目は未設定のまま始める
    ...holders.slice(0, 3).map(holder => `scoreboard players set ${holder} f ${r.pick(INTS)}`),
  ];
  functions[RESET] = [`data modify storage ${ns}:s log set value []`, `scoreboard players set #fuel${index} f ${FUEL}`];
  const member = () => `${ns}:${r.pick(names)}`;
  const tags: FuzzProgram["tags"] = {
    t0: [...new Set([member(), member(), member()])],
    t1: [member()],
    // 読み込まれない関数を必須で参照するタグは、タグごと消える
    t2: r.pick<FuzzProgram["tags"][string]>([[member(), `${ns}:broken`], [member(), { id: `${ns}:broken`, required: false }], [member(), `${ns}:none`], [`#${ns}:t0`, member()], [`#${ns}:t0`, member()], []]),
  };
  return { index, kind, ns, holders, functions, tags, commands: Array.from({ length: kind === "schedule" ? 6 : length }, () => writer.step()) };
}
