import { displayFields, isDisplayField } from "../entity/display-schema.ts";
import type { NbtPathNode, TextFormat } from "../../command/arguments.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { copyNbt, mergeNbt, removeNbtPath, setNbtPath } from "../../runtime/nbt-mutation.ts";
import { parseSnbt } from "../../command/snbt.ts";
import { toRawText } from "../text/rawtext.ts";

export const entityFields = [...displayFields, "CustomName", "Tags", "Fire", "OnGround", "Invisible", "NoGravity", "data", "interaction", "attack", "width", "height", "response"] as const;
export type EntityField = typeof entityFields[number];
export const isEntityField = (key: string): key is EntityField => (entityFields as readonly string[]).includes(key);

export interface EntityFieldUpdate {
  name?: {component?: NbtTag; display: string};
  tags?: string[];
  fire?: number;
  invisible?: boolean;
  noGravity?: boolean;
  data?: NbtCompound;
  interactionFields?: Partial<Record<"interaction" | "attack" | "width" | "height" | "response", NbtTag | null>>;
}

const unavailable = new Map([
  ["Glowing", "the Java outline flag has no Bedrock equivalent"],
  ["Invulnerable", "there is no generic setter for immunity to damage"],
  ["Silent", "there is no generic setter for entity sounds"],
  ["NoAI", "there is no generic setter to disable mob AI"],
  ["PersistenceRequired", "Script API persistence is an initial spawn option"],
  ["CanPickUpLoot", "item pickup depends on the Bedrock entity behavior"],
  ["DeathLootTable", "the death loot table belongs to the Bedrock entity definition"],
  ["Fixed", "Java item frames are entities and Bedrock item frames are blocks"],
  ["FromBucket", "bucket origin is not exposed by the Bedrock entity API"],
  ["IsImmuneToZombification", "zombification immunity is not exposed by the Bedrock entity API"],
  ["CanBreakDoors", "door breaking depends on the Bedrock entity behavior"],
  ["Sitting", "the Java ordered-to-sit flag is not exposed by the Bedrock entity API"],
]);

export function entityFieldRejection(key: string, write: boolean): string | undefined {
  if (isDisplayField(key) && write) return `${key}: display NBT updates are not implemented`;
  if (key === "OnGround" && write) return "OnGround: the Bedrock API can only observe physical contact with the ground";
  const reason = unavailable.get(key);
  if (reason) return `${key}: ${reason}`;
}

export function entityFieldPath(key: EntityField, parts: readonly NbtPathNode[], write: boolean): boolean {
  if (isDisplayField(key)) return !write;
  if (["data", "interaction", "attack"].includes(key)) return true;
  if (!parts.length) return true;
  if (key === "CustomName") return !write;
  return key === "Tags" && parts.length === 1 && (parts[0]?.kind === "index" || parts[0]?.kind === "all");
}

const unwrap = (tag: NbtTag): NbtTag => tag.type === "compound" && tag.value.size === 1 ? tag.value.get("") ?? tag : tag;

function componentList(parts: NbtTag[]): NbtTag {
  const wrapped = parts.some(part => part.type !== parts[0]?.type);
  const value = wrapped ? parts.map(part => part.type === "compound" ? part : nbt.compound({"": part})) : parts;
  return nbt.list(value[0]?.type ?? "end", value);
}

// The Java codec flattens a component list into the first component's extra and emits bare text-only children.
function normalizeName(tag: NbtTag): NbtTag {
  if (tag.type === "list" && tag.value.length) {
    const [head, ...siblings] = tag.value.map(part => normalizeName(unwrap(part)));
    if (!siblings.length) return head!;
    const root = head?.type === "compound" ? new Map(head.value) : new Map([["text", head!]]);
    const extra = root.get("extra");
    const parts = extra?.type === "list" ? extra.value.map(unwrap) : [];
    return nbt.compound(root.set("extra", componentList([...parts, ...siblings])));
  }
  if (tag.type !== "compound") return tag;
  const root = new Map(tag.value);
  const extra = root.get("extra");
  if (extra?.type === "list") {
    if (extra.value.length) root.set("extra", componentList(extra.value.map(part => normalizeName(unwrap(part)))));
    else root.delete("extra");
  }
  const literal = root.get("text");
  return root.size === 1 && literal?.type === "string" ? literal : nbt.compound(root);
}

const jsonStyles = ["color", "bold", "italic", "underlined", "strikethrough", "obfuscated", "insertion", "clickEvent", "hoverEvent", "font"];
const booleanStyles = new Set(jsonStyles.slice(1, 6));

function jsonName(tag: NbtTag): unknown {
  if (tag.type === "list") return tag.value.map(part => jsonName(unwrap(part)));
  if (tag.type === "compound") {
    const content = [...tag.value.keys()].filter(key => key !== "extra" && !jsonStyles.includes(key));
    const keys = content.concat(["extra", ...jsonStyles].filter(key => tag.value.has(key)));
    return Object.fromEntries(keys.map(key => {
      const part = tag.value.get(key)!;
      return [key, booleanStyles.has(key) && part.type === "byte" ? part.value !== 0 : jsonName(part)];
    }));
  }
  return tag.type === "long" ? String(tag.value) : tag.value;
}

/** Emit the name in the querying command's Java text format. */
export function entityFieldValue(key: EntityField, value: NbtTag | undefined, textFormat: TextFormat | undefined): NbtTag | undefined {
  return (key === "CustomName" || key === "text") && value && textFormat === "json" ? nbt.string(JSON.stringify(jsonName(value))) : value;
}

export function updateEntityField(
  update: EntityFieldUpdate, key: EntityField, path: readonly NbtPathNode[], before: NbtTag | undefined, value: NbtTag | undefined, merge: boolean, textFormat: TextFormat | undefined,
): number | string {
  if (key === "OnGround") return entityFieldRejection(key, true)!;
  const old = entityFieldValue(key, before, textFormat);
  const root = nbt.compound(old ? {[key]: copyNbt(old)} : {});
  const current = root.value.get(key);
  const changed = value
    ? merge && current?.type === "compound" && value.type === "compound" ? Number(mergeNbt(current, value)) : setNbtPath(root, path, value)
    : removeNbtPath(root, path);
  if (!changed) return 0;
  const next = root.value.get(key);
  if (["interaction", "attack", "width", "height", "response"].includes(key)) {
    let normalized = next;
    if (key === "width" || key === "height") {
      if (next && (typeof next.value !== "number" || !Number.isFinite(next.value) || next.value < 0)) return `${key}: expected a finite nonnegative number`;
      normalized = nbt.float(Math.fround(Number(next?.value ?? 1)));
    } else if (key === "response") {
      if (next && typeof next.value !== "number") return "response: expected a numeric boolean";
      normalized = nbt.byte(next?.value ? 1 : 0);
    } else if (next && next.type !== "compound") return `${key}: expected a compound`;
    (update.interactionFields ??= {})[key as "interaction" | "attack" | "width" | "height" | "response"] = normalized ?? null;
  } else if (key === "data") {
    if (next && next.type !== "compound") return "data: expected a compound";
    update.data = next ?? nbt.compound({});
  } else if (key === "CustomName") {
    if (!next) {
      update.name = {display: ""};
      return changed;
    }
    let component = next;
    if (textFormat === "json") {
      if (next.type !== "string") return "CustomName: legacy entity NBT requires a JSON string";
      try {
        component = parseSnbt(JSON.stringify(JSON.parse(next.value)));
      } catch {
        return "CustomName: invalid legacy JSON component";
      }
    }
    component = normalizeName(component);
    const converted = toRawText(component, {selector: () => ({ok: false, message: "dynamic selectors are unsupported in entity names"})});
    if (converted.issues.some(issue => issue.severity === "unsupported") || converted.rawtext.rawtext.some(part => part.text === undefined)) {
      return "unsupported entity NBT: CustomName requires a static text component for nameTag";
    }
    update.name = {component, display: converted.rawtext.rawtext.map(part => part.text).join("")};
  } else if (key === "Tags") {
    if (next && (next.type !== "list" || next.value.some(tag => tag.type !== "string" || !tag.value.length || tag.value.length >= 256))) {
      return "Tags: expected a list of nonempty strings shorter than 256 characters";
    }
    const tags = next?.value as Extract<NbtTag, {type: "string"}>[] | undefined;
    update.tags = [...new Set(tags?.map(tag => tag.value))];
    if (update.tags.length > 1024) return "Tags: Java supports at most 1024 distinct tags";
  } else if (key === "Invisible" || key === "NoGravity") {
    if (next && (next.type !== "byte" && next.type !== "short" && next.type !== "int")) return `${key}: expected an integer boolean`;
    if (key === "Invisible") update.invisible = Boolean(next?.value);
    else update.noGravity = Boolean(next?.value);
  } else {
    const amount = next?.value ?? 0;
    if (typeof amount !== "number" && typeof amount !== "bigint") return "Fire: expected a numeric duration in ticks";
    update.fire = typeof amount === "bigint" ? Number(BigInt.asIntN(16, amount)) : (amount << 16) >> 16;
  }
  return changed;
}
