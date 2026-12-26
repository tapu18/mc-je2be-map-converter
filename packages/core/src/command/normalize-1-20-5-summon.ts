import { legacyBannerTag } from "../features/item/banner.ts";
import { settleLegacyCount } from "../features/item/legacy-count.ts";
import { legacyEnchantments } from "../features/loot/legacy-tag.ts";
import { nbt, type NbtCompound, type NbtTag } from "../nbt/nbt.ts";
import { VANILLA_ITEM_KEYS } from "./legacy-item-keys.ts";
import { normalizeArguments } from "./normalize-arguments.ts";
import type { CommandNormalization } from "./normalize-command.ts";
import type { CommandIR } from "./parser.ts";

// The `Item` of a summoned item or frame from Java 1.20.4 and earlier, as Java 1.20.5 upgrades it (#1606). Compared with the
// upgrade itself in packages/bridge/src/versioned-grammar-item-tags.servers.test.ts.

type Component = [key: string, value: NbtTag];
const namespaced = (id: string) => id.includes(":") ? id : "minecraft:" + id;
const strings = (tag: NbtTag | undefined): string[] | undefined =>
  tag?.type === "list" && tag.value.every(entry => entry.type === "string") ? tag.value.map(entry => String(entry.value)) : undefined;
/** Bits of `HideFlags`. The component they hide has `show_in_tooltip` until 1.21.5. */
const hides = {enchantments: 1, unbreakable: 4, can_break: 8, can_place_on: 16, additional: 32, dyed_color: 64};
const hidden = {show_in_tooltip: nbt.byte(0)};

/** `CanDestroy` and `CanPlaceOn`: a block or a block tag with states. Undefined for one that also tests block NBT. */
function blockPredicates(tag: NbtTag): NbtTag[] | undefined {
  const predicates = strings(tag)?.map(text => {
    const [, id, states] = /^(#?[a-z0-9_.:/-]+)(?:\[([^\]]*)\])?$/.exec(text.trim()) ?? [];
    if (!id) return;
    const pairs = (states ?? "").split(",").filter(Boolean).map(pair => pair.split("=").map(part => part.trim()));
    if (pairs.some(pair => pair.length !== 2)) return;
    const blocks = id.startsWith("#") ? "#" + namespaced(id.slice(1)) : namespaced(id);
    return nbt.compound({blocks: nbt.string(blocks), ...(pairs.length && {state: nbt.compound(Object.fromEntries(pairs.map(([key, value]) => [key!, nbt.string(value!)])))})});
  });
  return predicates?.every(predicate => predicate !== undefined) ? predicates : undefined;
}

/**
 * The components of one key of the tag. The upgrade also turns an empty `CanDestroy` into any block and an empty `Enchantments`
 * into a glint, which 1.20.4 did not mean: those give nothing. So does the bit that hides attributes, which only changes the tooltip.
 * Undefined keeps the key in the tag, where the summon reports it.
 */
function keyComponents(id: string, tag: NbtCompound, key: string, value: NbtTag, flags: number): Component[] | undefined {
  const shown = (bit: number) => flags & bit ? hidden : {};
  switch (key) {
    case "HideFlags": return flags & hides.additional ? [["minecraft:hide_additional_tooltip", nbt.compound({})]] : [];
    case "CustomModelData": return value.type === "int" ? [["minecraft:custom_model_data", value]] : undefined;
    case "Damage": return typeof value.value === "number" ? value.value ? [["minecraft:damage", nbt.int(Math.trunc(value.value))]] : [] : undefined;
    case "Unbreakable": return value.value ? [["minecraft:unbreakable", nbt.compound(shown(hides.unbreakable))]] : [];
    case "CanDestroy": case "CanPlaceOn": {
      const name = key === "CanDestroy" ? "can_break" : "can_place_on", predicates = blockPredicates(value);
      return predicates && (predicates.length ? [["minecraft:" + name, nbt.compound({predicates: nbt.list("compound", predicates), ...shown(hides[name])})]] : []);
    }
    case "Enchantments": case "StoredEnchantments": {
      if (value.type !== "list") return;
      if (!value.value.length) return [];
      const name = key === "Enchantments" ? "minecraft:enchantments" : "minecraft:stored_enchantments";
      return legacyEnchantments(value).map(([component, levels]): Component => levels.type === "compound"
        ? [name, nbt.compound({levels, ...shown(key === "Enchantments" ? hides.enchantments : hides.additional)})] : [component, levels]);
    }
    case "display": {
      if (value.type !== "compound") return;
      const parts: Component[] = [];
      for (const [field, child] of value.value) {
        if (field === "Name" && child.type === "string") parts.push(["minecraft:custom_name", child]);
        else if (field === "Lore" && strings(child)) { if ((child.value as NbtTag[]).length) parts.push(["minecraft:lore", child]); }
        else if (field === "color" && typeof child.value === "number") parts.push(["minecraft:dyed_color", nbt.compound({rgb: nbt.int(child.value), ...shown(hides.dyed_color)})]);
        else return;
      }
      return parts;
    }
    case "pages": case "title": case "author": case "generation": case "resolved": {
      const raw = (text: string) => nbt.compound({raw: nbt.string(text)}), pages = tag.value.get("pages"), lines = strings(pages);
      if (pages && !lines || tag.value.has("filtered_pages") || tag.value.has("filtered_title")) return;
      // The first key of the book makes the whole component.
      const first = [...tag.value.keys()].find(name => ["pages", "title", "author", "generation", "resolved"].includes(name));
      const content = {...(lines?.length && {pages: nbt.list("compound", lines.map(raw))})};
      if (id === "minecraft:writable_book" && key === "pages") return lines?.length ? [["minecraft:writable_book_content", nbt.compound(content)]] : [];
      if (id !== "minecraft:written_book") return;
      const title = tag.value.get("title"), author = tag.value.get("author");
      // Java shows no page of a book without a title and an author.
      if (key !== first || title?.type !== "string" || author?.type !== "string") return [];
      const generation = tag.value.get("generation")?.value;
      return [["minecraft:written_book_content", nbt.compound({...content, title: raw(title.value), author,
        ...(typeof generation === "number" && generation && {generation: nbt.int(generation)}), ...(tag.value.get("resolved")?.value && {resolved: nbt.byte(1)})})]];
    }
  }
}

function upgradeStack(stack: NbtTag): NbtTag {
  if (stack.type !== "compound") return stack;
  const upgraded = nbt.compound(new Map(stack.value)), id = stack.value.get("id"), tag = stack.value.get("tag");
  upgraded.value.set("count", stack.value.get("Count") ?? nbt.byte(0));
  upgraded.value.delete("Count");
  settleLegacyCount(upgraded);
  if (tag?.type !== "compound" || id?.type !== "string") return upgraded;
  const java = namespaced(id.value), banner = legacyBannerTag(java, tag), source = banner?.rest ?? tag;
  const flags = source.value.get("HideFlags")?.value, components = new Map(banner?.components), data = nbt.compound({}), rest = nbt.compound({});
  for (const [key, value] of source.value) {
    if (!VANILLA_ITEM_KEYS.has(key)) { data.value.set(key, value); continue; }
    const parts = keyComponents(java, source, key, value, typeof flags === "number" ? flags : 0);
    if (!parts) rest.value.set(key, value);
    for (const [name, component] of parts ?? []) components.set(name, component);
  }
  if (data.value.size) components.set("minecraft:custom_data", data);
  upgraded.value.delete("tag");
  if (rest.value.size) upgraded.value.set("tag", rest);
  if (components.size) upgraded.value.set("components", nbt.compound(components));
  return upgraded;
}

/** 1.20.4 → 1.20.5: `Count` and `tag` of the stack that `summon` gives an item or a frame. Keys without a conversion stay in `tag`. */
export const normalizeSummonedItem = (ir: CommandIR): CommandNormalization => normalizeArguments(ir, (nodes, index, owner) => {
  const value = nodes[index]!.value, type = nodes[0]?.value, item = value?.kind === "nbt" && value.value.type === "compound" ? value.value.value.get("Item") : undefined;
  if (owner !== "summon" || type?.kind !== "resource" || !["item", "item_frame", "glow_item_frame"].includes(type.id.replace(/^minecraft:/, ""))) return;
  if (value?.kind !== "nbt" || value.value.type !== "compound" || !item) return;
  return {...value, value: nbt.compound(new Map([...value.value.value, ["Item", upgradeStack(item)]]))};
});
