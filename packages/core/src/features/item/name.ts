import { readJsonText } from "../../command/arguments.ts";
import { StringReader } from "../../command/reader.ts";
import { nbtList } from "../../command/snbt.ts";
import { nbt, type NbtTag } from "../../nbt/nbt.ts";
import { toRawText } from "../text/rawtext.ts";

// Item names as a Bedrock stack holds them: one string with format codes (#417, #914).

export const NAME_BYTES = 255;
const charBytes = (char: string) => { const code = char.codePointAt(0)!; return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4; };
export const utf8Length = (text: string): number => [...text].reduce((sum, char) => sum + charBytes(char), 0);
export function cutName(name: string, limit = NAME_BYTES): string {
  let bytes = 0, kept = "";
  for (const char of name) {
    if ((bytes += charBytes(char)) > limit) break;
    kept += char;
  }
  return kept;
}

/** JSON text as NBT. Java reads it leniently, so a string may hold raw line breaks, as many saved books do. */
export function parseJsonText(source: string): NbtTag | undefined {
  for (const json of [source, source.replaceAll("\r", "\\r").replaceAll("\n", "\\n").replaceAll("\t", "\\t")]) {
    const reader = new StringReader(json);
    try {
      const parsed = readJsonText(reader);
      reader.skipWhitespace();
      if (!reader.canRead()) return parsed;
    } catch { /* try the next form */ }
  }
}
export function parseText(value: NbtTag, json: boolean): NbtTag | undefined {
  return json && value.type === "string" ? parseJsonText(value.value) : value;
}

/** The pieces of a `translate` format, or undefined where Java shows the key itself. */
function formatPieces(format: string, args: readonly NbtTag[]): NbtTag[] | undefined {
  const pieces: NbtTag[] = [];
  let end = 0, next = 0;
  for (const match of format.matchAll(/%(?:(\d+)\$)?([A-Za-z%]|$)/g)) {
    const before = format.slice(end, match.index);
    if (before.includes("%")) return;
    if (before) pieces.push(nbt.string(before));
    end = match.index + match[0].length;
    if (match[0] === "%%") pieces.push(nbt.string("%"));
    else {
      const arg = match[2] === "s" ? args[match[1] ? Number(match[1]) - 1 : next++] : undefined;
      if (!arg) return;
      pieces.push(arg);
    }
  }
  const tail = format.slice(end);
  return tail.includes("%") ? undefined : [...pieces, nbt.string(tail)];
}
/**
 * Fill in `translate` formats such as `"%s\n\n%s"`. No key of Java's language file has a `%` (checked on 26.3), so such a key
 * is the text itself (#1012).
 */
function fillFormats(tag: NbtTag): NbtTag {
  if (tag.type === "list") return nbtList(tag.value.map(fillFormats));
  if (tag.type !== "compound") return tag;
  const value = new Map(tag.value);
  for (const key of ["", "extra", "with"]) {
    const child = value.get(key);
    if (child) value.set(key, fillFormats(child));
  }
  const key = value.get("translate"), fallback = value.get("fallback"), args = value.get("with"), extra = value.get("extra");
  if (key?.type !== "string" || !key.value.includes("%") || value.has("text")) return {type: "compound", value};
  const pieces = formatPieces(fallback?.type === "string" ? fallback.value : key.value, args?.type === "list" ? args.value : []);
  if (!pieces) return {type: "compound", value};
  for (const name of ["translate", "fallback", "with"]) value.delete(name);
  value.set("text", nbt.string("")).set("extra", nbtList([...pieces, ...(extra?.type === "list" ? extra.value : [])]));
  return {type: "compound", value};
}

/** Text with Bedrock format codes, and how it differs from the Java text. Undefined when it is not static text. */
export function styledText(value: NbtTag, json: boolean): {text: string; notes: string[]} | undefined {
  const parsed = parseText(value, json);
  if (!parsed) return;
  const {rawtext, issues} = toRawText(fillFormats(parsed), {selector: () => ({ok: false, message: "動的なセレクタ"})});
  if (issues.some(issue => issue.severity === "unsupported")
    || !rawtext.rawtext.every(part => part.text !== undefined && Object.keys(part).length === 1)) return;
  const text = rawtext.rawtext.map(part => part.text).join(""), notes = issues.map(issue => issue.message);
  // BE treats these two Java format codes as colors.
  const plain = text.replace(/§[mn]/g, "");
  if (plain !== text) notes.push("取り消し線・下線を落とした");
  return {text: plain, notes};
}

/** The Bedrock name of a stack with this `custom_name`, or undefined when it is not static text or Bedrock shows another name. */
export function bedrockItemName(value: NbtTag, json: boolean): string | undefined {
  const name = styledText(value, json);
  return name && cutName(name.text) || undefined;
}
