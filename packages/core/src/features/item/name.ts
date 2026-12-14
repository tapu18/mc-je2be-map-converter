import { readJsonText } from "../../command/arguments.ts";
import { StringReader } from "../../command/reader.ts";
import type { NbtTag } from "../../nbt/nbt.ts";
import { toRawText } from "../text/rawtext.ts";

// Item names as a Bedrock stack holds them: one string with format codes (#417, #914).

export const NAME_BYTES = 255;
const utf8Length = (char: string) => { const code = char.codePointAt(0)!; return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4; };
export function cutName(name: string): string {
  let bytes = 0, kept = "";
  for (const char of name) {
    if ((bytes += utf8Length(char)) > NAME_BYTES) break;
    kept += char;
  }
  return kept;
}

export function parseText(value: NbtTag, json: boolean): NbtTag | undefined {
  if (!json || value.type !== "string") return value;
  const reader = new StringReader(value.value);
  try {
    const parsed = readJsonText(reader);
    reader.skipWhitespace();
    return reader.canRead() ? undefined : parsed;
  } catch { return; }
}

/** Text with Bedrock format codes, and how it differs from the Java text. Undefined when it is not static text. */
export function styledText(value: NbtTag, json: boolean): {text: string; notes: string[]} | undefined {
  const parsed = parseText(value, json);
  if (!parsed) return;
  const {rawtext, issues} = toRawText(parsed, {selector: () => ({ok: false, message: "動的なセレクタ"})});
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
