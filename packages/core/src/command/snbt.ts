// SNBT（文字列で書いた NBT）の読み取り。コマンドの NBT 引数、テキスト（1.21.5 以降の SNBT 形式と、
// それ以前の JSON 形式）、データコンポーネントの値に使う。
//
// 1.21.5 で SNBT の文法が広がった（16進・2進の整数、符号の接尾辞、\n などのエスケープ、
// 型の混ざったリスト、bool() / uuid()）。数の書き方は版ごとに読み分ける（SnbtFormat）。
// 数以外は、版によらず両方を受け付ける上位集合として読む。そのため「ここで読めた」ことは
// 「その版の Java で読める」ことを意味しない（未確認、#13）。
import type { NbtTag, NbtTagType } from "../nbt/nbt.ts";
import type { TextFormat } from "./arguments.ts";
import { StringReader } from "./reader.ts";

const isUnquotedChar = (c: string): boolean =>
  (c >= "0" && c <= "9") || (c >= "A" && c <= "Z") || (c >= "a" && c <= "z") || c === "_" || c === "-" || c === "." || c === "+";

/**
 * 数の書き方を読む版。`snbt` は 1.21.5 以降、`json` は 1.21.4 以前（TextFormat と同じ境目）。
 * 新しい版は、数字・符号・`.` で始まって数として読めない語を構文の誤りにし、古い版は文字列にする（1539-snbt-number-syntax.md）。
 * 省略すると、新しい版で読めない語だけを古い版として読む。版がわからない定義、JSON のテキスト、`data get` の応答（`-Infinityd` など）に使う。
 */
export type SnbtFormat = TextFormat | undefined;

export function parseSnbt(input: string, format?: SnbtFormat): NbtTag {
  const r = new StringReader(input);
  const tag = readSnbtValue(r, format);
  r.skipWhitespace();
  if (r.canRead()) throw r.error("SNBT の後ろに余分な文字がある");
  return tag;
}

type ValueSpan = (start: number, end: number) => void;

export function readSnbtCompound(r: StringReader, format?: SnbtFormat, valueSpan?: ValueSpan): Extract<NbtTag, { type: "compound" }> {
  r.skipWhitespace();
  if (r.peek() !== "{") throw r.error("'{' が必要");
  return readCompound(r, format, valueSpan);
}

export function readSnbtValue(r: StringReader, format?: SnbtFormat): NbtTag {
  r.skipWhitespace();
  if (!r.canRead()) throw r.error("値が必要");
  const c = r.peek();
  if (c === "{") return readCompound(r, format);
  if (c === "[") return readListOrArray(r, format);
  if (c === '"' || c === "'") return { type: "string", value: readQuoted(r) };
  return readPrimitive(r, format);
}

function readKey(r: StringReader): string {
  r.skipWhitespace();
  const c = r.peek();
  if (c === '"' || c === "'") return readQuoted(r);
  const start = r.cursor;
  const key = r.readWhile(isUnquotedChar);
  if (!key) throw r.error("キーが必要", start);
  return key;
}

function readCompound(r: StringReader, format: SnbtFormat, valueSpan?: ValueSpan): Extract<NbtTag, { type: "compound" }> {
  r.expect("{");
  const value = new Map<string, NbtTag>();
  r.skipWhitespace();
  while (r.canRead() && r.peek() !== "}") {
    const key = readKey(r);
    r.skipWhitespace();
    r.expect(":");
    r.skipWhitespace();
    const start = r.cursor;
    value.set(key, readSnbtValue(r, format));
    valueSpan?.(start, r.cursor);
    r.skipWhitespace();
    if (r.peek() === ",") {
      r.skip();
      r.skipWhitespace();
    } else break;
  }
  r.skipWhitespace();
  r.expect("}");
  return { type: "compound", value };
}

function readListOrArray(r: StringReader, format: SnbtFormat): NbtTag {
  r.expect("[");
  const p = r.peek();
  if ((p === "B" || p === "I" || p === "L") && r.peek(1) === ";") {
    r.skip(2);
    const items = readElements(r, () => readArrayElement(r, p, format));
    if (p === "B") return { type: "byteArray", value: Int8Array.from(items, Number) };
    if (p === "I") return { type: "intArray", value: Int32Array.from(items, Number) };
    return { type: "longArray", value: BigInt64Array.from(items) };
  }
  return nbtList(readElements(r, () => readSnbtValue(r, format)));
}

const ARRAY_KINDS = { B: "b", I: "i", L: "l" } as const;

/** 新しい版は、配列の要素より狭い整数も読み、接尾辞がなければ配列の型で読む。古い版は同じ型の要素だけを読む。 */
function readArrayElement(r: StringReader, array: "B" | "I" | "L", format: SnbtFormat): bigint {
  const start = r.cursor;
  const word = r.readWhile(isUnquotedChar);
  const kind = ARRAY_KINDS[array];
  if (format !== "json") {
    const integer = modernInteger(word, kind);
    if (integer && INTEGER_BITS[integer.kind] <= INTEGER_BITS[kind]) return integer.value;
  }
  if (format !== "snbt") {
    if (array === "B" && /^(true|false)$/i.test(word)) return word.toLowerCase() === "true" ? 1n : 0n;
    const integer = legacyInteger(word);
    if (integer?.kind === kind) return integer.value;
  }
  throw r.error(`[${array};] の要素が不正 '${word}'`, start);
}

function readElements<T>(r: StringReader, read: () => T): T[] {
  const items: T[] = [];
  r.skipWhitespace();
  while (r.canRead() && r.peek() !== "]") {
    items.push(read());
    r.skipWhitespace();
    if (r.peek() === ",") {
      r.skip();
      r.skipWhitespace();
    } else break;
  }
  r.skipWhitespace();
  r.expect("]");
  return items;
}

function numberOf(t: NbtTag, r: StringReader): number {
  if (t.type === "byte" || t.type === "short" || t.type === "int" || t.type === "float" || t.type === "double") return t.value;
  if (t.type === "long") return Number(t.value);
  throw r.error(`数値が必要（${t.type}）`);
}

/**
 * 型が混ざったリストは、複合タグ以外の要素をキー "" の複合タグに包む（1.21.5 以降の Java の保存形式）。
 * パスと条件で読むときは unwrapListElement で外す（#1533）
 */
export function nbtList(items: NbtTag[]): NbtTag {
  const types = new Set(items.map((t) => t.type));
  if (types.size <= 1) return { type: "list", elementType: (items[0]?.type ?? "end") as NbtTagType, value: items };
  return {
    type: "list",
    elementType: "compound",
    value: items.map((t) => (t.type === "compound" ? t : { type: "compound", value: new Map([["", t]]) })),
  };
}

const ESCAPES: Record<string, string> = { b: "\b", s: " ", t: "\t", n: "\n", f: "\f", r: "\r", "\\": "\\", '"': '"', "'": "'" };

function readQuoted(r: StringReader): string {
  const quote = r.read();
  let out = "";
  while (r.canRead()) {
    const c = r.read();
    if (c === quote) return out;
    if (c !== "\\") {
      out += c;
      continue;
    }
    const e = r.read();
    if (e in ESCAPES) out += ESCAPES[e];
    else if (e === "x" || e === "u" || e === "U") {
      const n = e === "x" ? 2 : e === "u" ? 4 : 8;
      const hex = r.input.slice(r.cursor, r.cursor + n);
      if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== n) throw r.error(`不正なエスケープ '\\${e}${hex}'`);
      r.skip(n);
      out += String.fromCodePoint(parseInt(hex, 16));
    } else if (e === "N" && r.peek() === "{") {
      const end = r.input.indexOf("}", r.cursor);
      if (end < 0) throw r.error("\\N{...} が閉じていない");
      // 文字の名前を引く表は持たない。名前のまま残す
      out += `\\N${r.input.slice(r.cursor, end + 1)}`;
      r.cursor = end + 1;
    } else throw r.error(`不正なエスケープ '\\${e}'`, r.cursor - 1);
  }
  throw r.error("引用符が閉じていない");
}

function readPrimitive(r: StringReader, format: SnbtFormat): NbtTag {
  const start = r.cursor;
  const word = r.readWhile(isUnquotedChar);
  if (!word) throw r.error(`値が必要（'${r.peek()}'）`, start);
  // bool(...) / uuid(...)（1.21.5 以降）
  if ((word === "bool" || word === "uuid") && r.peek() === "(") {
    r.skip();
    const arg = readSnbtValue(r, format);
    r.skipWhitespace();
    r.expect(")");
    if (word === "bool") return { type: "byte", value: arg.type === "string" ? 0 : numberOf(arg, r) !== 0 ? 1 : 0 };
    const ints = arg.type === "string" ? uuidToInts(arg.value) : undefined;
    if (!ints) throw r.error("uuid() の引数は UUID の文字列", start);
    return { type: "intArray", value: ints };
  }
  const lower = word.toLowerCase();
  if (lower === "true") return { type: "byte", value: 1 };
  if (lower === "false") return { type: "byte", value: 0 };
  const num = (format !== "json" ? modernNumber(word) : undefined) ?? (format !== "snbt" ? legacyNumber(word) : undefined);
  if (num) return num;
  if (format === "snbt" && /^[0-9+\-.]/.test(word)) throw r.error(`数として読めない '${word}'`, start);
  return { type: "string", value: word };
}

// ---- 数（読める形の表と実測は docs/findings/05-コマンドの意味の違い/1539-snbt-number-syntax.md） ----

type IntegerKind = "b" | "s" | "i" | "l";
interface Integer { kind: IntegerKind; value: bigint }
const INTEGER_BITS: Record<IntegerKind, number> = { b: 8, s: 16, i: 32, l: 64 };

const integerTag = ({ kind, value }: Integer): NbtTag =>
  kind === "l" ? { type: "long", value } : { type: kind === "b" ? "byte" : kind === "s" ? "short" : "int", value: Number(value) };

// `_` は数字の間だけ。10進は 0 で始められない
const MODERN_INTEGER = /^([+-]?)(0x[0-9a-f]+(?:_+[0-9a-f]+)*|0b[01]+(?:_+[01]+)*|0|[1-9]\d*(?:_+\d+)*)((?:[su](?=[bsil]))?)([bsil]?)$/i;
const MODERN_FLOAT = /^[+-]?(?:\d+(?:_+\d+)*(?:\.(?:\d+(?:_+\d+)*)?)?|\.\d+(?:_+\d+)*)(?:e[+-]?\d+(?:_+\d+)*)?([fd]?)$/i;

/** 1.21.5 以降の整数。接尾辞がなければ fallback の型で読む */
function modernInteger(word: string, fallback: IntegerKind): Integer | undefined {
  const match = MODERN_INTEGER.exec(word);
  if (!match) return undefined;
  const [, sign = "", body = "", signedness = "", suffix = ""] = match;
  const magnitude = BigInt(body.replace(/_/g, ""));
  const kind = (suffix.toLowerCase() || fallback) as IntegerKind;
  const bits = INTEGER_BITS[kind];
  // 符号の接尾辞がなければ、10進は符号あり、16進・2進は符号なし（datapack/snbt-unsigned）
  if (signedness ? signedness.toLowerCase() === "u" : /^0[xb]/i.test(body)) {
    // 範囲に収まる値は、同じビット列の符号ありの値になる
    return sign === "-" || magnitude >= 1n << BigInt(bits) ? undefined : { kind, value: BigInt.asIntN(bits, magnitude) };
  }
  return inRange(kind, sign === "-" ? -magnitude : magnitude);
}

function inRange(kind: IntegerKind, value: bigint): Integer | undefined {
  return BigInt.asIntN(INTEGER_BITS[kind], value) === value ? { kind, value } : undefined;
}

function modernNumber(word: string): NbtTag | undefined {
  const integer = modernInteger(word, "i");
  if (integer) return integerTag(integer);
  const match = MODERN_FLOAT.exec(word);
  // 小数点も指数も接尾辞もない数は整数で、ここに来るのは上が拒んだものだけ
  if (!match || !/[.efd]/i.test(word)) return undefined;
  const tag = floatTag(word.replace(/_/g, ""), match[1]);
  return Number.isFinite(tag.value) ? tag : undefined;
}

function floatTag(text: string, suffix = ""): Extract<NbtTag, { type: "float" | "double" }> {
  const value = Number(text.replace(/[fd]$/i, ""));
  return suffix.toLowerCase() === "f" ? { type: "float", value: Math.fround(value) } : { type: "double", value };
}

/** 1.21.4 以前の整数 */
function legacyInteger(word: string): Integer | undefined {
  const match = /^([+-]?(?:0|[1-9]\d*))([bsl]?)$/i.exec(word);
  return match ? inRange((match[2]!.toLowerCase() || "i") as IntegerKind, BigInt(match[1]!)) : undefined;
}

function legacyNumber(word: string): NbtTag | undefined {
  const integer = legacyInteger(word);
  if (integer) return integerTag(integer);
  const match = /^[+-]?(?:\d+\.?|\d*\.\d+)(?:e[+-]?\d+)?([fd]?)$/i.exec(word);
  // 小数点も接尾辞もない指数表記（1e5）は文字列
  return match && (match[1] || word.includes(".")) ? floatTag(word, match[1]) : undefined;
}

/** Java の UUID.fromString と同じく、5つの16進の組（桁数は可変）を受け付ける */
export function uuidToInts(s: string): Int32Array | undefined {
  const parts = s.split("-");
  if (parts.length !== 5 || parts.some((p) => !/^[0-9a-fA-F]{1,16}$/.test(p))) return undefined;
  const [a, b, c, d, e] = parts.map((p) => BigInt(`0x${p}`)) as [bigint, bigint, bigint, bigint, bigint];
  const mask64 = (1n << 64n) - 1n;
  const most = ((a << 32n) | ((b & 0xffffn) << 16n) | (c & 0xffffn)) & mask64;
  const least = (((d & 0xffffn) << 48n) | (e & 0xffffffffffffn)) & mask64;
  return Int32Array.from([most >> 32n, most & 0xffffffffn, least >> 32n, least & 0xffffffffn].map((v) => Number(BigInt.asIntN(32, v))));
}
