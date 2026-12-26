import { nbt, type NbtCompound, type NbtTag } from "../nbt/nbt.ts";
import type { ArgumentValue, NbtPathNode } from "./arguments.ts";
import { lenientJsonText } from "./lenient-text.ts";
import { mapSelectorNbt, normalizeArguments } from "./normalize-arguments.ts";
import type { CommandNormalization } from "./normalize-command.ts";
import type { CommandIR, ParsedNode } from "./parser.ts";
import { renamedAt } from "./renamed-ids.ts";

const renamed = (id: string): string => renamedAt(id, "1.20.3");

/** The parts of NBT that Java itself reads. A key that a map chose for itself is in none of them. */
type Place = "data" | "stack" | "tag" | "display" | "texts" | "block" | "side" | "ids";

/** Where a key of an entity, a block entity or a stack leads. Lists are looked through. */
const places: Partial<Record<Place, Readonly<Record<string, Place>>>> = {
  data: {
    ...Object.fromEntries(["Item", "SelectedItem", "item", "Inventory", "EnderItems", "HandItems", "ArmorItems", "Items", "RecordItem", "Book"].map(key => [key, "stack"])),
    ...Object.fromEntries(["BlockState", "block_state", "blockState", "carriedBlockState", "inBlockState", "DisplayState"].map(key => [key, "block"])),
    Passengers: "data", TileEntityData: "data", CustomName: "texts", text: "texts", front_text: "side", back_text: "side",
  },
  stack: { tag: "tag", id: "ids" },
  tag: { display: "display", BlockEntityTag: "data", EntityTag: "data", Items: "stack", ChargedProjectiles: "stack", CanPlaceOn: "ids", CanDestroy: "ids", pages: "texts" },
  display: { Name: "texts", Lore: "texts" },
  block: { Name: "ids" },
  side: { messages: "texts" },
};

/** Java saves the texts of entities and signs in its own form, so a condition is compared with that and stays as written. */
const ownForm = (key: string, place: Place): boolean => place === "texts" && (key === "CustomName" || key === "text" || key === "messages");

/** `written`: Java completes an ID without a namespace, while a condition without it matches nothing. */
function upgrade(tag: NbtTag, place: Place, written: boolean): NbtTag {
  if (tag.type === "list") {
    const value = tag.value.map(child => upgrade(child, place, written));
    return value.some((child, index) => child !== tag.value[index]) ? { ...tag, value } : tag;
  }
  if (tag.type === "string") {
    if (place === "ids" || place === "block") {
      const id = renamed(written && tag.value === "grass" ? "minecraft:grass" : tag.value);
      return id === tag.value ? tag : nbt.string(id);
    }
    const text = place === "texts" ? lenientJsonText(tag.value) : undefined;
    return text?.changed ? nbt.string(JSON.stringify(text.value)) : tag;
  }
  if (tag.type !== "compound") return tag;
  const next: Readonly<Record<string, Place>> | undefined = places[place];
  let value: Map<string, NbtTag> | undefined;
  for (const [key, child] of tag.value) {
    const to = next && Object.hasOwn(next, key) ? next[key]! : undefined;
    if (!to || !written && ownForm(key, to)) continue;
    const upgraded = upgrade(child, to, written);
    if (upgraded !== child) (value ??= new Map(tag.value)).set(key, upgraded);
  }
  return value ? { type: "compound", value } : tag;
}

/** The NBT of an entity or a block entity that Java before 1.20.3 saved or a command of it writes. */
export const upgrade1_20_3Data = (data: NbtCompound): NbtCompound => upgrade(data, "data", true) as NbtCompound;
/** An item's `tag` of Java before 1.20.3. */
export const upgrade1_20_3ItemTag = (tag: NbtCompound, written = true): NbtCompound => upgrade(tag, "tag", written) as NbtCompound;

/** Where a path into an entity or a block leads, or undefined for data that Java does not read. */
function placeAt(path: readonly NbtPathNode[]): { place: Place; own: boolean } | undefined {
  let place: Place = "data", own = false;
  for (const node of path) {
    if (node.kind !== "key") continue;
    const next: Readonly<Record<string, Place>> | undefined = places[place];
    if (!next || !Object.hasOwn(next, node.key)) return;
    place = next[node.key]!;
    own = ownForm(node.key, place);
  }
  return { place, own };
}

function upgradePath(path: NbtPathNode[]): NbtPathNode[] {
  const result = path.map((node, index): NbtPathNode => {
    const at = node.kind === "filter" ? placeAt(path.slice(0, index)) : undefined;
    if (node.kind !== "filter" || !at) return node;
    const filter = upgrade(node.filter, at.place, false) as typeof node.filter;
    return filter === node.filter ? node : { ...node, filter };
  });
  return result.some((node, index) => node !== path[index]) ? result : path;
}

const targets = new Set(["entity", "block"]);

function upgradeValue(nodes: ParsedNode[], index: number, owner: string): ArgumentValue | undefined {
  const { value, parser } = nodes[index]!;
  switch (value?.kind) {
    case "block": {
      const id = value.tag ? value.id : renamed(value.id);
      // A block predicate compares its NBT, and `setblock` and `fill` write theirs.
      const data = value.nbt && upgrade(value.nbt, "data", parser === "minecraft:block_state");
      return id === value.id && data === value.nbt ? undefined : { ...value, id, ...(data && { nbt: data }) };
    }
    case "item": case "itemPredicate": {
      const id = value.tag ? value.id : renamed(value.id), legacyTag = value.legacyTag && upgrade1_20_3ItemTag(value.legacyTag, value.kind === "item");
      return id === value.id && legacyTag === value.legacyTag ? undefined : { ...value, id, ...(legacyTag && { legacyTag }) };
    }
    case "particle": {
      const options = value.options && upgrade(value.options, "data", true);
      return options === value.options ? undefined : { ...value, options: options! };
    }
    case "selector": return mapSelectorNbt(value, pattern => upgrade(pattern, "data", false) as NbtCompound);
    case "nbtPath": {
      if (!targets.has(nodes[index - 2]?.name ?? "")) return;
      const path = upgradePath(value.path);
      return path === value.path ? undefined : { ...value, path };
    }
    case "nbt": {
      if (owner !== "summon" && !(owner === "data" && targets.has(nodes[1]?.name ?? ""))) return;
      const target = owner === "data" && nodes[0]?.name === "modify" && nodes[3]?.value?.kind === "nbtPath" ? nodes[3].value.path : [];
      const at = placeAt(target), upgraded = at && upgrade(value.value, at.place, true);
      return !upgraded || upgraded === value.value ? undefined : { ...value, value: upgraded };
    }
  }
}

/**
 * 1.20.2 → 1.20.3: the block and item `grass` became `short_grass`, and JSON texts are read strictly (#1667). The texts of
 * arguments are read by their release in the parser; those in NBT are strings, which are rewritten here. Values of command
 * storage are the map's own data and stay.
 */
export const normalize1_20_3Names = (ir: CommandIR): CommandNormalization => normalizeArguments(ir, upgradeValue);
