// Puts the data that Chunker 1.21.0 drops from placed items back into its output (#906), in the form that the runtime's `give`
// leaves on a stack. Measured with BDS in poc/terrain-converter/container-items.servers.test.ts.
import {
  child, componentBlocks, itemComponentsProperty, joinLore, legacyDisplayModelData, nbt, savedLoreLine, serializeStorage, stackSpec, VANILLA_ITEM_KEYS,
  type MappingLookup, type NbtCompound, type NbtTag,
} from "@je2be/core";

/** The data of one stack. What Chunker carries over, such as enchantments, is not listed. */
export interface ItemRestore {
  name?: string;
  lore?: string[];
  unbreakable?: true;
  /** Bedrock block IDs */
  canBreak?: string[];
  canPlaceOn?: string[];
  /** Java components that the runtime keeps for conditions and NBT reads */
  components?: NbtCompound;
  /** Stacks inside this one by slot */
  nested?: [slot: number, item: ItemRestore][];
}
/** `covered`: the components or old tag keys that the data replaces. `looks`: those of them whose look Bedrock does not show. */
export interface ItemPlan { restore: ItemRestore; covered: ReadonlySet<string>; looks: ReadonlySet<string> }

const list = (tag: NbtTag | undefined): NbtTag[] => tag?.type === "list" ? tag.value : [];
const customData = "minecraft:custom_data", customModelData = "minecraft:custom_model_data", customName = "minecraft:custom_name";
const unseen = new Set([customModelData, "minecraft:enchantment_glint_override"]);
const restored = new Set([...unseen, customData, customName, "minecraft:item_name", "minecraft:lore", "minecraft:unbreakable", "minecraft:can_break", "minecraft:can_place_on"]);

/** A component with the names it has in the saved stack. */
interface Saved { key: string; value: NbtTag; fields: string[] }

/** An item `tag` up to Java 1.20.4 as the components of later versions. */
function legacyComponents(tag: NbtCompound): Saved[] {
  const saved: Saved[] = [], own = [...tag.value].filter(([key]) => !VANILLA_ITEM_KEYS.has(key));
  if (own.length) saved.push({key: customData, value: nbt.compound(new Map(own)), fields: own.map(([key]) => key)});
  const add = (key: string, value: NbtTag | undefined, field: string) => { if (value) saved.push({key, value, fields: [field]}); };
  const display = child(tag, "display"), unbreakable = child(tag, "Unbreakable")?.value;
  add(customModelData, child(tag, "CustomModelData"), "CustomModelData");
  add(customName, child(display, "Name"), "display.Name");
  add("minecraft:lore", child(display, "Lore"), "display.Lore");
  if (unbreakable) add("minecraft:unbreakable", nbt.compound({}), "Unbreakable");
  return saved;
}

function savedComponents(stack: NbtCompound): Saved[] {
  const tag = child(stack, "tag"), components = child(stack, "components");
  const saved = [
    ...(tag?.type === "compound" ? legacyComponents(tag) : []),
    ...(components?.type === "compound" ? [...components.value].map(([key, value]): Saved => ({key: key.includes(":") ? key : "minecraft:" + key, value, fields: [key]})) : []),
  ];
  // Before 1.21.4 the model data was one number.
  return saved.map(entry => {
    if (entry.key !== customModelData) return entry;
    const item = child(legacyDisplayModelData(nbt.compound({item: nbt.compound({components: nbt.compound({[customModelData]: entry.value})})})), "item");
    return {...entry, value: child(child(item, "components"), customModelData)!};
  });
}

/** What can be put back on a saved stack, without the stacks inside it. A value that `give` could not reproduce is left out. */
export function planItem(stack: NbtCompound, id: string, json: boolean, mappings: MappingLookup | undefined): ItemPlan {
  const restore: ItemRestore = {}, covered = new Set<string>(), looks = new Set<string>(), kept = nbt.compound({});
  const saved = savedComponents(stack), named = saved.some(({key}) => key === customName);
  for (const {key, value, fields} of saved) {
    if (!restored.has(key) || key === customData && value.type === "compound" && !value.value.size) continue;
    const blocks = mappings && componentBlocks({key, value}, mappings);
    const read = stackSpec({kind: "item", id, tag: false, components: [{key, value, removed: false, ...(blocks && {bedrockBlocks: blocks})}]}, 1, json);
    if (typeof read === "string") continue;
    const {name, lore, unbreakable, canBreak, canPlaceOn, customData: data, compared} = read.stack;
    if (name && (key === customName || !named)) restore.name = name;
    if (lore) restore.lore = lore;
    if (unbreakable) restore.unbreakable = unbreakable;
    if (canBreak) restore.canBreak = canBreak;
    if (canPlaceOn) restore.canPlaceOn = canPlaceOn;
    if (data) kept.value.set(customData, data);
    for (const [name, tag] of compared?.value ?? []) kept.value.set(name, tag);
    for (const field of fields) {
      covered.add(field);
      if (unseen.has(key)) looks.add(field);
    }
  }
  if (kept.value.size) restore.components = kept;
  return {restore, covered, looks};
}

/**
 * Up to 1.21.4 a can_break or can_place_on predicate naming several blocks, and from 1.21.5 a list of predicates, makes Chunker
 * drop every item of the container, or the item frame. Removes these from the world that Chunker reads, at any depth.
 */
export function stripEmptyingPredicates(tag: NbtTag): boolean {
  if (tag.type === "list") return tag.value.map(stripEmptyingPredicates).some(changed => changed);
  if (tag.type !== "compound") return false;
  let changed = false;
  for (const [key, value] of tag.value) {
    const empties = /^(?:minecraft:)?can_(?:break|place_on)$/.test(key)
      && (value.type === "list" || list(child(value, "predicates")).some(predicate => child(predicate, "blocks")?.type === "list"));
    if (empties) tag.value.delete(key);
    if (empties || stripEmptyingPredicates(value)) changed = true;
  }
  return changed;
}

// Kinds of Bedrock items among the targets of the item table. The server test compares both with BDS.
const ids = (...patterns: string[]) => new RegExp(`^minecraft:(?:${patterns.join("|")})$`);
const durable = ids(
  ".+_(?:helmet|chestplate|leggings|boots|sword|spear|axe|pickaxe|shovel|hoe|on_a_stick)", "wolf_armor",
  "bow|brush|crossbow|elytra|fishing_rod|flint_and_steel|mace|shears|shield|trident",
);
const single = ids(
  "(?:.+_)?(?:boat|raft|bundle|harness|shulker_box|minecart|potion|stew|soup)", ".+_(?:bucket|banner_pattern|horse_armor|nautilus_armor)", "music_disc_.+",
  "bed|enchanted_book|goat_horn|saddle|spyglass|totem_of_undying|writable_book",
);
export const isDurable = (bedrockId: string): boolean => durable.test(bedrockId);
export const isSingleStack = (bedrockId: string): boolean => single.test(bedrockId) || isDurable(bedrockId);

/** A dynamic property holds at most this many bytes. */
const PROPERTY_BYTES = 32767;

function compoundIn(parent: NbtCompound, key: string): NbtCompound {
  const known = child(parent, key);
  if (known?.type === "compound") return known;
  const created = nbt.compound({});
  parent.value.set(key, created);
  return created;
}
const strings = (values: readonly string[]): NbtTag => nbt.list("string", values.map(nbt.string));

/** Where Bedrock keeps the items of an item: in shulker boxes, and in bundles. */
const contents = ["Items", "storage_item_component_content"];

/** Put the data on a Bedrock stack. False when some of it has no place there; the rest is still written. */
export function restoreItem(item: NbtTag | undefined, data: ItemRestore, scriptModule: string): boolean {
  const id = child(item, "Name")?.value;
  if (item?.type !== "compound" || typeof id !== "string" || !id) return false;
  let complete = true;
  for (const [slot, inner] of data.nested ?? []) {
    const entry = contents.flatMap(key => list(child(child(item, "tag"), key))).find(entry => child(entry, "Slot")?.value === slot);
    if (!restoreItem(entry, inner, scriptModule)) complete = false;
  }
  let lore: readonly Parameters<typeof savedLoreLine>[0][] | undefined = data.lore, property: string | undefined;
  if (data.components) {
    if (isSingleStack(id)) {
      property = serializeStorage(data.components);
      if (Buffer.byteLength(property) > PROPERTY_BYTES) { property = undefined; complete = false; }
    } else {
      const lines = lore ?? list(child(child(child(item, "tag"), "display"), "Lore")).flatMap(line => line.type === "string" ? [line.value] : []);
      try { lore = joinLore(lines, data.components); } catch { complete = false; }
    }
  }
  if (data.canBreak) item.value.set("CanDestroy", strings(data.canBreak));
  if (data.canPlaceOn) item.value.set("CanPlaceOn", strings(data.canPlaceOn));
  const tag = () => compoundIn(item, "tag");
  if (data.name !== undefined) compoundIn(tag(), "display").value.set("Name", nbt.string(data.name));
  if (lore) compoundIn(tag(), "display").value.set("Lore", strings(lore.map(savedLoreLine)));
  if (data.unbreakable && isDurable(id)) tag().value.set("Unbreakable", nbt.byte(1));
  if (property !== undefined) compoundIn(compoundIn(tag(), "DynamicProperties"), scriptModule).value.set(itemComponentsProperty, nbt.string(property));
  return complete;
}

/** Bedrock's slot for each Java slot of a brewing stand (#889). */
const brewingSlots = [1, 2, 3, 0, 4];

/** The stack of a Bedrock block entity at a Java slot, or its only stack. */
export function blockEntityItem(be: NbtCompound, slot: number | undefined): NbtTag | undefined {
  if (slot === undefined) return ["book", "item", "Item", "RecordItem"].map(key => child(be, key)).find(tag => tag?.type === "compound");
  const native = child(be, "id")?.value === "BrewingStand" ? brewingSlots[slot] : slot, items = list(child(be, "Items"));
  // Some blocks list every slot in order without naming it.
  return items.find(entry => child(entry, "Slot")?.value === native) ?? (items.some(entry => child(entry, "Slot")) ? undefined : items[slot]) ?? child(be, `Item${slot + 1}`);
}
