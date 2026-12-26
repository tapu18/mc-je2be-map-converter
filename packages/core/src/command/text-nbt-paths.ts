import { compactText } from "../features/text/nbt-format.ts";
import type { NbtCompound, NbtTag } from "../nbt/nbt.ts";
import { readNbtPath, type NbtPathNode } from "./arguments.ts";
import { CommandSyntaxError, StringReader } from "./reader.ts";

// The `nbt` of a text component is a path in a string. Normalization rewrites it there, and the runtime parses it (#1571).

/** Stands in the string for the `count` that the author wrote as `Count`, which a path of a command marks as `legacyCount`. */
const legacyCountKey = "je2be:legacy_count";
const bareKey = /^[^\s"'[\].{}]+$/;

function writePath(path: readonly NbtPathNode[]): string {
  return path.map((node, index) => {
    if (node.kind === "all") return "[]";
    if (node.kind === "index") return `[${node.index}]`;
    if (node.kind === "filter") return node.compound ? compactText(node.filter, true) : `[${compactText(node.filter, true)}]`;
    const key = node.legacyCount ? legacyCountKey : node.key;
    return (index ? "." : "") + (bareKey.test(key) ? key : JSON.stringify(key));
  }).join("");
}

/** The path in the `nbt` of a text component, or undefined when it is not one. */
export function readTextPath(text: string): NbtPathNode[] | undefined {
  const reader = new StringReader(text);
  try {
    const path = readNbtPath(reader);
    if (reader.canRead()) return;
    return path.map(node => node.kind === "key" && node.key === legacyCountKey ? { kind: "key", key: "count", legacyCount: true } : node);
  } catch (error) {
    if (error instanceof CommandSyntaxError) return;
    throw error;
  }
}

/** The path as its author wrote it, for messages. */
export const authoredTextPath = (text: string): string => text.replaceAll(legacyCountKey, "Count");

/** Rewrite the paths into entities and blocks throughout a text. A text without changes is returned as it is. */
export function mapTextPaths(text: NbtTag, map: (path: NbtPathNode[], source: "entity" | "block") => NbtPathNode[]): NbtTag {
  if (text.type === "list") {
    const value = text.value.map(child => mapTextPaths(child, map));
    return value.some((child, index) => child !== text.value[index]) ? { ...text, value } : text;
  }
  if (text.type !== "compound") return text;
  const value = new Map([...text.value].map(([key, child]): [string, NbtTag] => [key, mapTextPaths(child, map)]));
  const nbt = value.get("nbt"), source = (["entity", "block"] as const).find(key => value.get(key)?.type === "string");
  const path = nbt?.type === "string" && source ? readTextPath(nbt.value) : undefined;
  if (path) {
    const before = writePath(path), after = writePath(map(path, source!));
    if (after !== before) value.set("nbt", { type: "string", value: after });
  }
  return [...value].some(([key, child]) => child !== text.value.get(key)) ? { type: "compound", value } satisfies NbtCompound : text;
}
