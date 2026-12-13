// How Java turns an NBT value into the text of an `nbt` component (#840). Measured per version in
// packages/runtime-host/src/text-nbt-versions.servers.test.ts; see docs/text-components.md.
import type { NbtTag } from "../../nbt/nbt.ts";
import { unwrapElement } from "./component.ts";

/** A piece of text with the color Java 26.1+ gives it. */
export type Run = { text: string; color?: "aqua" | "gold" | "gray" | "green" | "red" };

/** Java's `Double.toString`. NBT numbers have no negative zero. */
function decimal(value: number): string {
  if (value === 0) return "0.0";
  const size = Math.abs(value);
  if (size >= 1e-3 && size < 1e7) return String(value) + (Number.isInteger(value) ? ".0" : "");
  if (!Number.isFinite(value)) return String(value);
  const shortest = value.toExponential();
  // Java writes at least two digits, and picks the nearest two when one would do (4.9E-324).
  const [mantissa, exponent] = (shortest.includes(".") ? shortest : value.toExponential(1)).split("e") as [string, string];
  return `${mantissa}E${Number(exponent)}`;
}

/** Java's `Float.toString`: the shortest decimal that reads back as the same float. */
function floatDecimal(value: number): string {
  for (let digits = 1; digits < 9; digits++) {
    const short = Number(value.toPrecision(digits));
    if (Math.fround(short) === value) return decimal(short);
  }
  return decimal(Number(value.toPrecision(9)));
}

const numberText = (tag: Extract<NbtTag, {type: "byte" | "short" | "int" | "long" | "float" | "double"}>): [string, string] => {
  switch (tag.type) {
    case "byte": return [String(tag.value), "b"];
    case "short": return [String(tag.value), "s"];
    case "int": return [String(tag.value), ""];
    case "long": return [String(tag.value), "L"];
    case "float": return [floatDecimal(tag.value), "f"];
    case "double": return [decimal(tag.value), "d"];
  }
};

/** The quote Java picks is the one that does not come first in the text. */
function quoted(value: string, escapeControls: boolean): [quote: string, body: string] {
  const quote = /["']/.exec(value)?.[0] === '"' ? "'" : '"';
  let body = value.replaceAll("\\", "\\\\").replaceAll(quote, "\\" + quote);
  if (escapeControls) {
    const names: Record<string, string> = {"\b": "\\b", "\t": "\\t", "\n": "\\n", "\f": "\\f", "\r": "\\r"};
    // eslint-disable-next-line no-control-regex
    body = body.replace(/[\u0000-\u001f]/g, c => names[c] ?? "\\x" + c.charCodeAt(0).toString(16).padStart(2, "0"));
  }
  return [quote, body];
}

/** Keys written without quotes: by Java 1.21.4 and before and in the colored text, and by `toString` since 1.21.5. */
const wordKey = /^[A-Za-z0-9._+-]+$/;
const plainKey = /^(?!(?:true|false)$)[A-Za-z._][A-Za-z0-9._+-]*$/i;
const arrayName = {byteArray: "B", intArray: "I", longArray: "L"} as const;

/**
 * The text of a value up to Java 1.21.11: compact SNBT, and a string as it is. `legacy` is the SNBT up to 1.21.4, which
 * writes control characters as they are and leaves keys such as `1a` bare.
 */
export function compactText(tag: NbtTag, legacy: boolean): string {
  const write = (value: NbtTag): string => {
    switch (value.type) {
      case "string": { const [quote, body] = quoted(value.value, !legacy); return quote + body + quote; }
      case "compound": return "{" + [...value.value].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => {
        if ((legacy ? wordKey : plainKey).test(key)) return `${key}:${write(child)}`;
        const [quote, body] = quoted(key, !legacy);
        return `${quote}${body}${quote}:${write(child)}`;
      }).join(",") + "}";
      case "list": return "[" + value.value.map(item => write(unwrapElement(item))).join(",") + "]";
      case "byteArray": case "intArray": case "longArray": {
        const suffix = value.type === "intArray" ? "" : arrayName[value.type];
        return `[${arrayName[value.type]};${Array.from<number | bigint, string>(value.value, item => item + suffix).join(",")}]`;
      }
      default: return numberText(value).join("");
    }
  };
  return tag.type === "string" ? tag.value : write(tag);
}

/** Entries in the order of the `java.util.HashMap` that Java 26.1+ shows without sorting. */
function hashOrder<T>(map: ReadonlyMap<string, T>): [string, T][] {
  let capacity = 16;
  while (map.size > capacity * 0.75) capacity *= 2;
  const bucket = (key: string) => {
    let hash = 0;
    for (let i = 0; i < key.length; i++) hash = Math.imul(hash, 31) + key.charCodeAt(i) | 0;
    return (hash ^ hash >>> 16) & capacity - 1;
  };
  return [...map].map(entry => ({entry, at: bucket(entry[0])})).sort((a, b) => a.at - b.at).map(({entry}) => entry);
}

const MAX_DEPTH = 64, MAX_ARRAY = 128, OMITTED = "<...>";

/** The text of a value since Java 26.1: spaced, quoted and colored SNBT. `plain` leaves the colors out. */
export function prettyRuns(tag: NbtTag, plain: boolean): Run[] {
  const runs: Run[] = [];
  const put = (text: string, color?: Run["color"]) => { if (text) runs.push({text, ...(color && !plain && {color})}); };
  const string = (value: string, color: Run["color"]) => {
    const [quote, body] = quoted(value, true);
    put(quote); put(body, color); put(quote);
  };
  const number = ([value, suffix]: [string, string]) => { put(value, "gold"); put(suffix, "red"); };
  const write = (value: NbtTag, depth: number): void => {
    switch (value.type) {
      case "string": return string(value.value, "green");
      case "compound": case "list": {
        const [open, close] = value.type === "list" ? "[]" : "{}";
        const size = value.type === "list" ? value.value.length : value.value.size;
        put(open!);
        if (size && depth >= MAX_DEPTH) put(OMITTED, "gray");
        else if (value.type === "list") value.value.forEach((child, index) => { if (index) put(", "); write(unwrapElement(child), depth + 1); });
        else hashOrder(value.value).forEach(([key, child], index) => {
          if (index) put(", ");
          if (wordKey.test(key)) put(key, "aqua");
          else string(key, "aqua");
          put(": ");
          write(child, depth + 1);
        });
        return put(close!);
      }
      case "byteArray": case "intArray": case "longArray": {
        const suffix = {byteArray: "b", intArray: "", longArray: "L"}[value.type];
        put("["); put(arrayName[value.type], "red"); put(";");
        value.value.subarray(0, MAX_ARRAY).forEach((item: number | bigint, index: number) => {
          put(" "); number([String(item), suffix]);
          if (index < value.value.length - 1) put(",");
        });
        if (value.value.length > MAX_ARRAY) put(OMITTED, "gray");
        return put("]");
      }
      default: return number(numberText(value));
    }
  };
  write(tag, 0);
  return runs;
}
