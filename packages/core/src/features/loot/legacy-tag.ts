import type { ItemComponent } from "../../command/arguments.ts";
import { VANILLA_ITEM_KEYS } from "../../command/legacy-item-keys.ts";
import { normalizeModelData } from "../../command/normalize-1-21-4.ts";
import { nbtList } from "../../command/snbt.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { legacyBannerTag, upgradeBannerTooltip } from "../item/banner.ts";
import { parseText } from "../item/name.ts";

/** The item NBT of Java 1.20.4 and earlier as the components that replaced it (#1012). */
export interface LegacyParts {
  /** The map's own keys, which merge into `custom_data`. */
  data?: NbtCompound;
  /** Fields that merge into `written_book_content`, as maps give the pages and the title in separate functions. */
  book?: NbtCompound;
  components: [key: string, value: NbtTag][];
  problems: string[];
}

const jsonText = (tag: NbtTag): NbtTag => {
  const text = parseText(tag, true);
  if (!text) throw Error("テキストを読めない");
  return text;
};
const texts = (tag: NbtTag): NbtTag => {
  if (tag.type !== "list") throw Error("リストでない");
  return nbtList(tag.value.map(jsonText));
};
const namespaced = (id: string) => id.includes(":") ? id : "minecraft:" + id;

export function legacyEnchantments(tag: NbtTag): [string, NbtTag][] {
  if (tag.type !== "list") throw Error("リストでない");
  const levels = nbt.compound({});
  for (const entry of tag.value) {
    const id = entry.type === "compound" ? entry.value.get("id") : undefined, level = entry.type === "compound" ? entry.value.get("lvl") : undefined;
    if (id?.type === "string" && typeof level?.value === "number") levels.value.set(namespaced(id.value), nbt.int(Math.max(0, Math.min(255, Math.trunc(level.value)))));
  }
  // `Enchantments:[{}]` is a common way to make an item glint.
  return levels.value.size || !tag.value.length ? [["minecraft:enchantments", levels]] : [["minecraft:enchantment_glint_override", nbt.byte(1)]];
}

function blocks(tag: NbtTag): NbtTag {
  if (tag.type !== "list") throw Error("リストでない");
  return nbtList(tag.value.map(block => nbt.compound({blocks: block})));
}

function converted(key: string, tag: NbtTag, book: NbtCompound): [string, NbtTag][] | undefined {
  switch (key) {
    case "CustomModelData": {
      const upgraded = normalizeModelData<ItemComponent>({key: "minecraft:custom_model_data", removed: false, value: tag});
      if (typeof upgraded === "string") throw Error(upgraded);
      return [["minecraft:custom_model_data", upgraded.value!]];
    }
    case "Enchantments": return legacyEnchantments(tag);
    case "StoredEnchantments": return legacyEnchantments(tag).map(([, value]) => ["minecraft:stored_enchantments", value]);
    case "Damage": return [["minecraft:damage", typeof tag.value === "number" ? nbt.int(tag.value) : tag]];
    case "Unbreakable": return tag.value ? [["minecraft:unbreakable", nbt.compound({})]] : [];
    case "CanDestroy": return [["minecraft:can_break", blocks(tag)]];
    case "CanPlaceOn": return [["minecraft:can_place_on", blocks(tag)]];
    case "HideFlags": return tag.value ? [["minecraft:tooltip_display", tag]] : [];
    case "AttributeModifiers": return [["minecraft:attribute_modifiers", tag]];
    case "pages": book.value.set("pages", texts(tag)); return [];
    case "title": case "author": case "generation": book.value.set(key, tag); return [];
    // Java resolves the dynamic text of the pages once. The converter accepts static text only.
    case "resolved": return [];
    case "display": {
      if (tag.type !== "compound") throw Error("compound でない");
      return [...tag.value].map(([name, value]): [string, NbtTag] => {
        if (name === "Name") return ["minecraft:custom_name", jsonText(value)];
        if (name === "Lore") return ["minecraft:lore", texts(value)];
        if (name === "color") return ["minecraft:dyed_color", value];
        throw Error(`display.${name}`);
      });
    }
  }
}

/** `id` is the item, where it is known: a banner's tag has parts of its own (#1468). */
export function legacyParts(tag: NbtCompound, id?: string): LegacyParts {
  const data = nbt.compound({}), book = nbt.compound({}), components: [string, NbtTag][] = [], problems: string[] = [];
  const banner = id === undefined ? undefined : legacyBannerTag(id, tag);
  if (banner) {
    const stack = upgradeBannerTooltip(nbt.compound({id: nbt.string(id!), components: nbt.compound(Object.fromEntries(banner.components))}));
    const kept = stack.type === "compound" ? stack.value.get("components") : undefined;
    if (kept?.type === "compound") components.push(...kept.value);
    tag = banner.rest;
  }
  for (const [key, value] of tag.value) {
    if (!VANILLA_ITEM_KEYS.has(key)) { data.value.set(key, value); continue; }
    try {
      const parts = converted(key, value, book);
      if (parts) components.push(...parts);
      else problems.push(`旧アイテム NBT の ${key} は未対応`);
    } catch (e) { problems.push(`旧アイテム NBT の ${key} を変換できない: ${e instanceof Error ? e.message : String(e)}`); }
  }
  return {...(data.value.size && {data}), ...(book.value.size && {book}), components, problems};
}
