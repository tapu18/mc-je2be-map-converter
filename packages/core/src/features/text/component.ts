// Java's text component codec on NBT: how a component written to an entity is stored (#381, #890).
import type { TextFormat } from "../../command/arguments.ts";
import { parseSnbt } from "../../command/snbt.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";

/** 1.21.5+ wraps each element of a mixed-type list as `{"": value}`. */
export const unwrapElement = (tag: NbtTag): NbtTag => tag.type === "compound" && tag.value.size === 1 ? tag.value.get("") ?? tag : tag;

/** A list of components, wrapped when their types differ. */
export function componentList(parts: NbtTag[]): NbtTag {
  const wrapped = parts.some(part => part.type !== parts[0]?.type);
  const value = wrapped ? parts.map(part => part.type === "compound" ? part : nbt.compound({"": part})) : parts;
  return nbt.list(value[0]?.type ?? "end", value);
}

/** The unwrapped `extra` of a component. */
export function componentChildren(tag: NbtTag): NbtTag[] {
  const extra = tag.type === "compound" ? tag.value.get("extra") : undefined;
  return extra?.type === "list" ? extra.value.map(unwrapElement) : [];
}

/** The component with these children. A component of nothing but a literal text is stored as a bare string. */
export function withChildren(tag: NbtTag, children: NbtTag[]): NbtTag {
  const root = tag.type === "compound" ? new Map(tag.value) : new Map([["text", tag]]);
  if (children.length) root.set("extra", componentList(children));
  else root.delete("extra");
  const literal = root.get("text");
  return root.size === 1 && literal?.type === "string" ? literal : nbt.compound(root);
}

// The Java codec flattens a component list into the first component's extra and emits bare text-only children.
export function normalizeComponent(tag: NbtTag): NbtTag {
  if (tag.type === "list" && tag.value.length) {
    const [head, ...siblings] = tag.value.map(part => normalizeComponent(unwrapElement(part)));
    return siblings.length ? withChildren(head!, [...componentChildren(head!), ...siblings]) : head!;
  }
  return tag.type === "compound" ? withChildren(tag, componentChildren(tag).map(normalizeComponent)) : tag;
}

const jsonStyles = ["color", "bold", "italic", "underlined", "strikethrough", "obfuscated", "insertion", "clickEvent", "hoverEvent", "font"];
const booleanStyles = new Set(jsonStyles.slice(1, 6));
const styles = new Set([...jsonStyles, "click_event", "hover_event", "shadow_color"]);
/** Style fields, which a resolved component passes on to what its content resolved to. */
export const componentStyle = (tag: NbtCompound): [string, NbtTag][] => [...tag.value].filter(([key]) => styles.has(key));

/** A component as the value `JSON.stringify` turns into Java's JSON text. */
export function componentJson(tag: NbtTag): unknown {
  if (tag.type === "list") return tag.value.map(part => componentJson(unwrapElement(part)));
  if (tag.type === "compound") {
    const content = [...tag.value.keys()].filter(key => key !== "extra" && !jsonStyles.includes(key));
    const keys = content.concat(["extra", ...jsonStyles].filter(key => tag.value.has(key)));
    return Object.fromEntries(keys.map(key => {
      const part = tag.value.get(key)!;
      return [key, booleanStyles.has(key) && part.type === "byte" ? part.value !== 0 : componentJson(part)];
    }));
  }
  return tag.type === "long" ? String(tag.value) : tag.value;
}

/** The component held by an entity field, or undefined for a legacy field that is not JSON. */
export function parseComponent(tag: NbtTag, textFormat: TextFormat | undefined): NbtTag | undefined {
  if (textFormat !== "json") return tag;
  if (tag.type !== "string") return;
  try {
    return parseSnbt(JSON.stringify(JSON.parse(tag.value)));
  } catch {
    return;
  }
}

const stringContents = ["text", "translate", "keybind", "selector", "nbt"];

/**
 * Keep what Java's codec can decode, or return undefined when nothing can be. Java drops the undecodable elements of a
 * list and leaves the field as it was when the component itself is invalid (scenarios/datapack/display-nbt).
 */
export function decodeComponent(tag: NbtTag): NbtTag | undefined {
  if (tag.type === "string") return tag;
  const decodeAll = (parts: NbtTag[]) => parts.flatMap(part => decodeComponent(unwrapElement(part)) ?? []);
  if (tag.type === "list") {
    const parts = decodeAll(tag.value);
    return parts.length ? normalizeComponent(componentList(parts)) : undefined;
  }
  if (tag.type !== "compound") return;
  const score = tag.value.get("score");
  const content = stringContents.find(key => tag.value.has(key));
  if (content ? tag.value.get(content)!.type !== "string"
    : score ? score.type !== "compound" || score.value.get("name")?.type !== "string" || score.value.get("objective")?.type !== "string"
      : !["object", "sprite", "player"].some(key => tag.value.has(key))) return;
  const value = new Map([...tag.value].map(([key, part]): [string, NbtTag] =>
    [key, booleanStyles.has(key) && typeof part.value === "number" ? nbt.byte(part.value ? 1 : 0) : part]));
  return withChildren(nbt.compound(value), decodeAll(componentChildren(tag)));
}
