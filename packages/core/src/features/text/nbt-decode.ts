// The component that `interpret` reads from an NBT value (#840). Java shows nothing for a value it cannot decode as a
// whole. Recorded per version in packages/runtime-host/src/text-nbt-versions.java.json.
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { componentList, normalizeComponent, unwrapElement } from "./component.ts";
import { textKind } from "./components.ts";
import { compactText } from "./nbt-format.ts";

const escapes: Record<string, string> = {b: "\b", f: "\f", n: "\n", r: "\r", t: "\t"};
const jsonNumber = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/** Gson's lenient JSON, with which Java up to 1.21.4 reads the text of the value. Undefined when it is not one value. */
function lenientJson(text: string): NbtTag | undefined {
  let at = 0;
  const space = () => { while (/\s/.test(text[at] ?? "")) at++; };
  const take = (chars: string) => { space(); return at < text.length && chars.includes(text[at]!) ? text[at++] : undefined; };
  const string = (quote: string): string | undefined => {
    let value = "";
    for (; at < text.length; at++) {
      const c = text[at]!;
      if (c === quote) { at++; return value; }
      if (c !== "\\") { value += c; continue; }
      const escaped = text[++at] ?? "";
      if (escaped === "u") {
        const code = text.slice(at + 1, at + 5);
        if (!/^[\da-f]{4}$/i.test(code)) return;
        value += String.fromCharCode(parseInt(code, 16));
        at += 4;
      } else if (escaped in escapes) value += escapes[escaped];
      else if (escaped && "\n'\"\\/".includes(escaped)) value += escaped;
      else return;
    }
  };
  const word = () => {
    const start = at;
    while (at < text.length && !/[\s{}[\]:,/\;#=]/.test(text[at]!)) at++;
    return text.slice(start, at) || undefined;
  };
  const read = (): NbtTag | undefined => {
    if (take("[")) {
      const values: NbtTag[] = [];
      if (take("]")) return nbt.list("end", []);
      do {
        const value = read();
        if (!value) return;
        values.push(value);
      } while (take(",;"));
      return take("]") ? nbt.list(values[0]!.type, values) : undefined;
    }
    if (take("{")) {
      const entries = new Map<string, NbtTag>();
      if (take("}")) return {type: "compound", value: entries};
      do {
        const quote = take("\"'"), key = quote ? string(quote) : word();
        if (key === undefined || !take(":")) return;
        const value = read();
        if (!value) return;
        entries.set(key, value);
      } while (take(",;"));
      return take("}") ? {type: "compound", value: entries} : undefined;
    }
    const quote = take("\"'");
    if (quote) {
      const value = string(quote);
      return value === undefined ? undefined : nbt.string(value);
    }
    const value = word();
    if (value === undefined || /^null$/i.test(value)) return;
    if (/^(?:true|false)$/i.test(value)) return nbt.byte(value.toLowerCase() === "true" ? 1 : 0);
    if (!jsonNumber.test(value)) return nbt.string(value);
    return Number.isInteger(Number(value)) ? nbt.int(Number(value)) : nbt.double(Number(value));
  };
  const value = read();
  space();
  return at === text.length ? value : undefined;
}

const colors = new Set(["black", "dark_blue", "dark_green", "dark_aqua", "dark_red", "dark_purple", "gold", "gray", "dark_gray", "blue", "green", "aqua", "red", "light_purple", "yellow", "white"]);
const flags = ["bold", "italic", "underlined", "strikethrough", "obfuscated"];
/** The content key that `type` selects. */
const typed: Record<string, string> = {text: "text", translatable: "translate", score: "score", selector: "selector", keybind: "keybind", nbt: "nbt", object: "object"};
const isNumber = (tag: NbtTag): boolean => typeof tag.value === "number" || typeof tag.value === "bigint";

function decodeList(tag: NbtTag, accept: (tag: NbtTag) => NbtTag | undefined): NbtTag[] | undefined {
  if (tag.type !== "list") return;
  const values = tag.value.map(part => accept(unwrapElement(part)));
  return values.every(value => value !== undefined) ? values : undefined;
}

function decodeCompound(tag: NbtCompound, json: boolean): NbtTag | undefined {
  const value = new Map(tag.value);
  const type = value.get("type");
  if (type) {
    const key = type.type === "string" ? typed[type.value] : undefined;
    if (!key || !value.has(key)) return;
    for (const other of Object.values(typed)) if (other !== key) value.delete(other);
  }
  const kind = textKind(value), content = value.get(kind);
  if (kind === "empty" || !content) return;
  if (kind === "score") {
    if (content.type !== "compound" || content.value.get("name")?.type !== "string" || content.value.get("objective")?.type !== "string") return;
  } else if (kind !== "object" && content.type !== "string") return;
  if (kind === "nbt" && !["entity", "block", "storage"].some(source => value.get(source)?.type === "string")) return;
  for (const flag of flags) {
    const set = value.get(flag);
    if (!set) continue;
    if (json ? set.type !== "byte" : !isNumber(set)) return;
    value.set(flag, nbt.byte(Number(set.value) ? 1 : 0));
  }
  const color = value.get("color");
  if (color) {
    if (color.type !== "string") return;
    const hex = /^#([\da-f]{1,6})$/i.exec(color.value)?.[1];
    if (hex) value.set("color", nbt.string("#" + hex.padStart(6, "0")));
    else if (!colors.has(color.value)) return;
  }
  const extra = value.get("extra");
  if (extra) {
    const children = decodeList(extra, part => decode(part, json));
    if (!children?.length) return;
    value.set("extra", componentList(children));
  }
  const args = kind === "translate" ? value.get("with") : undefined;
  if (args) {
    const parts = decodeList(args, part => isNumber(part) ? part : decode(part, json));
    if (!parts) return;
    if (parts.length) value.set("with", componentList(parts));
  }
  return {type: "compound", value};
}

function decode(tag: NbtTag, json: boolean): NbtTag | undefined {
  if (tag.type === "string") return tag;
  if (tag.type === "compound") return decodeCompound(tag, json);
  const parts = decodeList(tag, part => decode(part, json));
  return parts?.length ? normalizeComponent(componentList(parts)) : undefined;
}

/** `json`: Java up to 1.21.4, which reads the value's text as JSON instead of decoding the value. */
export function interpretNbt(tag: NbtTag, json: boolean): NbtTag | undefined {
  const value = json ? lenientJson(compactText(tag, true)) : tag;
  return value && decode(value, json);
}
