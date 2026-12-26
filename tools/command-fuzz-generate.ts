// スコアと storage だけを読む命令の列を、seed から作る（#1494）。同じ seed と番号からは同じ列ができる。
// 命令は状態を見ずに作る。最初に置いた値からパスを取り出すので、多くの命令が実在する値に当たる。
import { nbtToPlain, parseSnbt, type NbtTag, type TextFormat } from "../packages/core/src/index.ts";

export interface FuzzStep {
  /** 作った命令。 */
  command: string;
  /** 結果と成否をスコアに取る形。Java にも中核にもこれを流す。 */
  wrapped: string;
}
export interface FuzzSequence {
  index: number;
  kind: "score" | "storage";
  storage: string;
  /** 列が書き換えるスコアの保持者（目的変数は `f`）。 */
  holders: string[];
  steps: FuzzStep[];
}

export const OBJECTIVES = ["f", "r"] as const;
export const resultHolder = (index: number, step: number): string => `#r${index}.${step}`;
export const successHolder = (index: number, step: number): string => `#s${index}.${step}`;

export class Random {
  private state: number;
  /** 1.21.5 より前の SNBT で書く。型の混ざったリストと、文字列になる数の書き方を、わざと混ぜる値のほかには作らない。 */
  readonly legacy: boolean;
  constructor(seed: number, index: number, legacy = false) {
    this.legacy = legacy;
    this.state = (Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(index + 1, 0xc2b2ae35)) >>> 0;
  }
  /** mulberry32 */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(low: number, high: number): number { return low + Math.floor(this.next() * (high - low + 1)); }
  chance(p: number): boolean { return this.next() < p; }
  pick<T>(items: readonly T[]): T { return items[this.int(0, items.length - 1)]!; }
}

/** 非有限の数を戻し、型の混ざったリストの要素から包みを外す（Java の応答は外した形）。 */
export function canonical(tag: NbtTag): NbtTag {
  if (tag.type === "string") {
    const [, sign, name, suffix] = /^(-?)(Infinity|NaN)([fd])$/.exec(tag.value) ?? [];
    return name ? { type: suffix === "f" ? "float" : "double", value: Number(`${sign}${name}`) } : tag;
  }
  if (tag.type === "compound") return { type: "compound", value: new Map([...tag.value].map(([key, value]) => [key, canonical(value)])) };
  if (tag.type !== "list") return tag;
  return { ...tag, value: tag.value.map(item => {
    const inner = item.type === "compound" && item.value.size === 1 ? item.value.get("") : undefined;
    return canonical(inner ?? item);
  }) };
}

const INTS = [0, 1, -1, 2, -2, 3, 7, -7, 10, 100, -100, 46341, 65536, -65536, 1073741824, 2147483647, -2147483648, 2147483646, -2147483647];
const OPERATIONS = ["=", "+=", "-=", "*=", "/=", "%=", "<", ">", "><"];
const KEYS = ["a", "b", "c", "l", "s"];
const STRINGS = ['""', '"x"', '"abc"', '"abcdef"', '"1"', '"a b"', "'q\"q'", '"q\'q"', '"back\\\\slash"', '"é日本"', '"😀z"', "bare", "true_ish"];
const NUMBERS: Record<string, readonly string[]> = {
  byte: ["0b", "1b", "-1b", "127b", "-128b", "true", "false"],
  short: ["0s", "1s", "300s", "-32768s", "32767s"],
  int: ["0", "1", "2", "-5", "2147483647", "-2147483648", "0x1F", "0b101", "1_000"],
  long: ["0L", "1L", "9007199254740993L", "9223372036854775807L", "-9223372036854775808L"],
  float: ["0f", "0.1f", "1.5f", "-2.5f", "16777216f", "1e10f"],
  double: ["0d", "-0.0d", "0.1", "1.5", "-2.5d", "1e3", "12345678.9", "1e-5", ".5"],
};
const KINDS = Object.keys(NUMBERS);
/** 1.21.5 より前の Java が数として読む書き方だけ（1.20.4 で実測、#1597）。 */
const LEGACY_NUMBERS: Record<string, readonly string[]> = {
  ...NUMBERS,
  int: ["0", "1", "2", "-5", "2147483647", "-2147483648", "31", "1000"],
  double: ["0d", "-0.0d", "0.1", "1.5", "-2.5d", "1000d", "12345678.9", "0.00001", ".5"],
};
const number = (r: Random, kind: string): string => r.pick((r.legacy ? LEGACY_NUMBERS : NUMBERS)[kind]!);
/** 書けるが Java が拒む見込みの値。文法の差を見るために少しだけ混ぜる。 */
const ODD = ["128b", "2147483648", "40000s", "1__0", "01", "[1,,2]", "{a:1,}", "[1,]", "+1", "1u", "255ub", "1e400", "bool(2)"];
const LEGACY_ODD = [...ODD, "1e3", "0x1F", "1_000", '[1,"x"]', "[1b,2]", "[{a:1},[]]"];

function compound(r: Random, depth: number): string {
  const keys = KEYS.filter(() => r.chance(0.4));
  return `{${keys.map(key => `${key}:${value(r, depth - 1)}`).join(",")}}`;
}

function element(r: Random, kind: string, depth: number): string {
  if (kind === "compound") return compound(r, depth);
  if (kind === "string") return r.pick(STRINGS);
  if (kind === "list") return list(r, depth - 1);
  return number(r, kind);
}

function list(r: Random, depth: number): string {
  const kinds = [...KINDS, "string", "compound", "compound", "compound", ...(depth > 0 ? ["list"] : [])];
  const kind = r.pick(kinds), mixed = r.chance(0.15) && !r.legacy;
  return `[${Array.from({ length: r.int(0, 4) }, () => element(r, mixed ? r.pick(kinds) : kind, depth)).join(",")}]`;
}

function value(r: Random, depth: number): string {
  const roll = r.next();
  if (depth > 0 && roll < 0.3) return compound(r, depth);
  if (depth > 0 && roll < 0.55) return list(r, depth);
  if (roll < 0.62) return r.pick(["[B;1b,2b,-1b]", "[B;]", "[I;1,2,3]", "[I;]", "[L;1L,2L]"]);
  if (roll < 0.75) return r.pick(STRINGS);
  return number(r, r.pick(KINDS));
}

/** 根の値。どのキーにも値があり、リストと複合が必ず入る。 */
function rootValue(r: Random): string {
  return `{a:${value(r, 2)},b:${compound(r, 2)},c:${value(r, 1)},l:${list(r, 2)},s:${r.pick(STRINGS)}}`;
}

/** 型を保ったまま書き直す。値の一部から条件を作るときに使う。 */
function snbt(tag: NbtTag): string {
  switch (tag.type) {
    case "compound": return `{${[...tag.value].map(([key, child]) => `${/^\w+$/.test(key) ? key : JSON.stringify(key)}:${snbt(child)}`).join(",")}}`;
    case "list": return `[${tag.value.map(snbt).join(",")}]`;
    case "string": return JSON.stringify(tag.value);
    case "byteArray": return `[B;${[...tag.value].map(v => `${v}b`).join(",")}]`;
    case "intArray": return `[I;${[...tag.value].join(",")}]`;
    case "longArray": return `[L;${[...tag.value].map(v => `${v}L`).join(",")}]`;
    default: return `${String(nbtToPlain(tag))}${{ byte: "b", short: "s", int: "", long: "L", float: "f", double: "d" }[tag.type]}`;
  }
}

/** 値の一部だけを残した条件。たまに値を変えて外す。 */
function pattern(r: Random, tag: NbtTag, inList = false): string {
  if (r.chance(0.08) && !(inList && r.legacy)) return value(r, 1);
  if (tag.type === "compound") {
    return `{${[...tag.value].filter(() => r.chance(0.5)).map(([key, child]) => `${/^\w+$/.test(key) ? key : JSON.stringify(key)}:${pattern(r, child)}`).join(",")}}`;
  }
  if (tag.type === "list" && tag.value.length) {
    return `[${Array.from({ length: r.int(0, tag.value.length + 1) }, () => pattern(r, r.pick(tag.value), true)).join(",")}]`;
  }
  return snbt(tag);
}

function compoundPattern(r: Random, tag: NbtTag | undefined): string {
  if (tag?.type === "compound") {
    const text = pattern(r, tag);
    if (text.startsWith("{")) return text;
  }
  return compound(r, 1);
}

/** 根の値をたどりながら作ったパス。たまに実在しないキーや範囲外の番号へそれる。 */
function path(r: Random, root: NbtTag): string {
  if (r.chance(0.04)) return compoundPattern(r, root);
  let text = "", current: NbtTag | undefined = root;
  for (let depth = r.int(1, 4); depth > 0; depth--) {
    const last = depth === 1;
    if (current?.type === "compound" || !text || current === undefined) {
      const known: string[] = current?.type === "compound" ? [...current.value.keys()] : [];
      const key: string = known.length && r.chance(0.85) ? r.pick(known) : r.pick([...KEYS, "z", '"k y"']);
      text += `${text ? "." : ""}${/^\w+$/.test(key) || key.startsWith('"') ? key : JSON.stringify(key)}`;
      current = current?.type === "compound" ? current.value.get(key) : undefined;
      if (r.chance(0.08) && (current?.type === "compound" || r.chance(0.2))) text += compoundPattern(r, current);
      if (current === undefined && !last && r.chance(0.4)) {
        text += r.pick(["[]", "[0]", "[-1]", "[{a:1}]", "[{}]"]);
      }
    } else if (current.type === "list" || current.type.endsWith("Array")) {
      const items: readonly NbtTag[] = current.type === "list" ? current.value : [];
      const size = (current as { value: { length: number } }).value.length;
      const roll = r.next(), chosen: NbtTag | undefined = items.length ? r.pick(items) : undefined;
      if (roll < 0.3) text += "[]";
      else if (roll < 0.6) text += `[${compoundPattern(r, chosen)}]`;
      else text += `[${r.int(-size - 1, size)}]`;
      current = chosen;
    } else {
      if (r.chance(0.9)) break;
      text += r.pick([".x", "[0]", "[]", "[{}]"]);
      break;
    }
  }
  return text;
}

const SCALES = ["1", "1", "0.5", "-1", "0", "0.1", "0.001", "2.5", "100", "10000000000", "-10000000000", "0.3333333", "-0.7", "1e10"];

function scoreStep(r: Random, holders: readonly string[]): string {
  const target = r.pick(holders);
  if (r.chance(0.7)) return `scoreboard players operation ${target} f ${r.pick(OPERATIONS)} ${r.pick(holders)} f`;
  const op = r.pick(["set", "set", "add", "remove", "get", "reset"]);
  if (op === "get" || op === "reset") return `scoreboard players ${op} ${target} f`;
  const n = r.pick(INTS);
  return `scoreboard players ${op} ${target} f ${op === "set" ? n : Math.min(2147483647, Math.abs(n))}`;
}

function storageStep(r: Random, id: string, root: NbtTag): string {
  const at = () => path(r, root), source = () => r.chance(0.05) ? `storage ${id}` : `storage ${id} ${at()}`;
  const roll = r.next();
  if (roll < 0.5) {
    const op = r.pick(["set", "set", "merge", "append", "prepend", "insert"]);
    const from = r.next();
    const bounds = r.pick(["", "", ` ${r.int(-4, 5)}`, ` ${r.int(-4, 5)} ${r.int(-4, 5)}`]);
    const text = from < 0.55 ? `value ${r.chance(0.06) ? r.pick(r.legacy ? LEGACY_ODD : ODD) : op === "merge" && r.chance(0.8) ? compound(r, 2) : value(r, 2)}` : from < 0.85 ? `from ${source()}` : `string ${source()}${bounds}`;
    // 範囲はパスの後ろにだけ書ける
    return `data modify storage ${id} ${at()} ${op === "insert" ? `insert ${r.int(-4, 4)}` : op} ${/^string storage \S+ -?\d/.test(text) ? `string storage ${id} s${bounds}` : text}`;
  }
  if (roll < 0.68) {
    const inner = r.pick([`scoreboard players set #n f ${r.pick(INTS)}`, `scoreboard players set #n f ${r.pick(INTS)}`, `data get storage ${id} ${at()}`, `data get storage ${id} ${at()} ${r.pick(SCALES)}`]);
    return `execute store ${r.pick(["result", "result", "result", "success"])} storage ${id} ${at()} ${r.pick(KINDS)} ${r.pick(SCALES)} run ${inner}`;
  }
  if (roll < 0.84) return `execute ${r.pick(["if", "if", "unless"])} data storage ${id} ${at()}`;
  if (roll < 0.9) return `data get storage ${id} ${at()}${r.chance(0.6) ? ` ${r.pick(SCALES)}` : ""}`;
  if (roll < 0.96) return `data remove storage ${id} ${at()}`;
  return `data merge storage ${id} ${compound(r, 2)}`;
}

/** 結果と成否を、列と手ごとに別の保持者へ取る。呼ばれなかった store は値がないことで分かる。 */
function wrap(command: string, index: number, step: number): string {
  const stores = `execute store result score ${resultHolder(index, step)} r store success score ${successHolder(index, step)} r`;
  return command.startsWith("execute ") ? `${stores} ${command.slice("execute ".length)}` : `${stores} run ${command}`;
}

/** `format` は流す Java の版の SNBT の読み方。1.21.5 より前（`json`）では、その版が読めない値を減らす。 */
export function generateSequence(seed: number, index: number, format: TextFormat = "snbt", length = 12): FuzzSequence {
  const r = new Random(seed, index, format === "json"), storage = `fz:s${index}`;
  const kind = r.chance(0.25) ? "score" : "storage";
  const commands: string[] = [];
  const holders = kind === "score" ? ["a", "b", "c", "d"].map(name => `#${name}${index}`) : [];
  if (kind === "score") {
    // 4 人目は未設定のまま始める
    for (const holder of holders.slice(0, 3)) commands.push(`scoreboard players set ${holder} f ${r.chance(0.7) ? r.pick(INTS) : r.int(-2147483648, 2147483647)}`);
    while (commands.length < length) commands.push(scoreStep(r, holders));
  } else {
    const text = rootValue(r);
    const root = canonical(parseSnbt(text));
    commands.push(`data merge storage ${storage} ${text}`);
    while (commands.length < length) commands.push(storageStep(r, storage, root));
  }
  return { index, kind, storage, holders, steps: commands.map((command, step) => ({ command, wrapped: wrap(command, index, step) })) };
}
