// Items stored in placed containers, lecterns (#842) and item frames (#852). Chunker converts them; this plans what to put back
// (#906) and reports what does not reach BE. What Chunker 1.21.0 keeps and drops was measured with BDS
// (poc/terrain-converter/container-items.servers.test.ts).
import {
  blockEntities, child, parseJsonText, profileText, textFormatFor,
  type MappingLookup, type NbtCompound, type NbtTag, type TextFormat,
} from "@je2be/core";
import { editBlockEntities } from "./bedrock-db.ts";
import { blockEntityItem, planItem, restoreItem, type ItemPlan, type ItemRestore } from "./item-restore.ts";

/**
 * custom_data: data that the runtime's item conditions compare. book_click: click actions in a written book.
 * adventure: can_break / can_place_on. text: names, lore and pages that change. appearance: data that only conditions still see.
 * dropped: other data known to be lost. unverified: data whose result has not been measured.
 */
export type PlacedItemIssueKind = "custom_data" | "book_click" | "adventure" | "text" | "appearance" | "dropped" | "unverified";

export interface PlacedItemIssue {
  kind: PlacedItemIssueKind;
  dimension: string;
  pos: [number, number, number];
  /** Java block entity type of the container, or entity type of the item frame */
  container: string;
  /** Slots of the container, in saved order. Absent for single-item blocks such as lecterns. */
  slots?: number[];
  item: string;
  /** Container items around the item, outermost first (a shulker box inside a chest) */
  within?: string[];
  /** Components (or old tag keys) concerned */
  fields: string[];
}

export interface PlacedItemReport {
  /** Containers, lecterns or item frames holding at least one item */
  containers: number;
  /** Item stacks in them, without the contents of nested containers */
  items: number;
  issues: PlacedItemIssue[];
}

export const emptyPlacedItemReport = (): PlacedItemReport => ({ containers: 0, items: 0, issues: [] });

/** Data for one stack of the converted world. */
export interface PlacedItemRestore {
  dimension: string;
  pos: [number, number, number];
  slot?: number;
  item: ItemRestore;
  /** Report the data as lost, when the converted world has no such stack. */
  lost: () => void;
}

type Found = Map<PlacedItemIssueKind, Set<string>>;
type Visit = (item: NbtTag, within: string[]) => void;
interface Scope { text: TextFormat; restored: (field: string) => boolean; add: (kind: PlacedItemIssueKind, field: string) => void; nested: (items: NbtTag | undefined) => void }

const list = (tag: NbtTag | undefined): NbtTag[] => tag?.type === "list" ? tag.value : [];
const string = (tag: NbtTag | undefined): string | undefined => tag?.type === "string" ? tag.value : undefined;
const num = (tag: NbtTag | undefined): number => tag && typeof tag.value === "number" ? tag.value : NaN;
const plain = (id: string): string => id.replace(/^minecraft:/, "");
const truthy = (tag: NbtTag | undefined): boolean => num(tag) !== 0 && !Number.isNaN(num(tag));

const ENCHANTMENTS = new Set([
  "aqua_affinity", "bane_of_arthropods", "binding_curse", "blast_protection", "breach", "channeling", "density", "depth_strider",
  "efficiency", "feather_falling", "fire_aspect", "fire_protection", "flame", "fortune", "frost_walker", "impaling", "infinity",
  "knockback", "looting", "loyalty", "luck_of_the_sea", "lunge", "lure", "mending", "multishot", "piercing", "power",
  "projectile_protection", "protection", "punch", "quick_charge", "respiration", "riptide", "sharpness", "silk_touch", "smite",
  "soul_speed", "swift_sneak", "thorns", "unbreaking", "vanishing_curse", "wind_burst",
]);
const LOST_ENCHANTMENTS = new Set(["sweeping_edge", "sweeping"]);

function enchantments(ids: readonly string[], field: string, { add }: Scope): void {
  for (const id of ids.map(plain)) if (!ENCHANTMENTS.has(id)) add(LOST_ENCHANTMENTS.has(id) ? "dropped" : "unverified", `${field}（${id}）`);
}

/** Text that Chunker flattens: the formatting codes of the 16 colors and the literal text survive, nothing else. */
const CHANGED_KINDS = new Map([["translate", "翻訳"], ["keybind", "キー割り当て"], ["score", "スコア"], ["selector", "セレクタ"], ["nbt", "NBT"]]);
const CHANGED_STYLES = new Map([["color_hex", "16 進の色"], ["hover", "ホバー"], ["font", "フォント"]]);
function text(tag: NbtTag | undefined, field: string, scope: Scope): void {
  if (!tag) return;
  const value = scope.text === "json" && tag.type === "string" ? parseJsonText(tag.value) : tag;
  if (!value) { scope.add("unverified", `${field}（読み取れない JSON）`); return; }
  const { kinds, styles } = profileText(value);
  // A restored text has no such parts, except `translate` used as a format, which is filled in.
  const changed = [...(scope.restored(field) ? [] : [...kinds]).map(kind => CHANGED_KINDS.get(kind)), ...[...styles].map(style => CHANGED_STYLES.get(style))].filter(label => label !== undefined);
  if (changed.length) scope.add("text", `${field}（${changed.join("・")}）`);
  if (kinds.has("object")) scope.add("unverified", `${field}（object）`);
  if (styles.has("click") && field.includes("page")) scope.add("book_click", field);
}

/** can_break / can_place_on that is not restored. Chunker keeps the plain block IDs of the form up to 1.21.4. */
function adventure(tag: NbtTag, field: string, { add }: Scope): void {
  const predicates = child(tag, "predicates");
  if (!predicates) { add("adventure", field); return; }
  for (const predicate of list(predicates)) {
    const blocks = child(predicate, "blocks");
    if (blocks?.type !== "string" || blocks.value.startsWith("#")) add("adventure", field);
    else if (child(predicate, "state") || child(predicate, "nbt")) add("adventure", `${field}（ブロック ID 以外の条件）`);
  }
}

function blockEntityData(tag: NbtTag, field: string, scope: Scope): void {
  if (tag.type !== "compound") return;
  for (const [key, value] of tag.value) {
    if (key === "Items") scope.nested(value);
    else if (key === "CustomName") scope.add("dropped", `${field}（CustomName）`);
    else if (key !== "id" && key !== "Patterns") scope.add("unverified", field);
  }
}

type Check = (tag: NbtTag, field: string, scope: Scope) => void;
const kept: Check = () => {};
const dropped: Check = (_tag, field, { add }) => add("dropped", field);
const customData: Check = (tag, field, { add }) => { if (tag.type !== "compound" || tag.value.size) add("custom_data", field); };

const COMPONENTS = new Map<string, Check>([
  ...["damage", "repair_cost", "dyed_color", "trim", "base_color", "ominous_bottle_amplifier", "container_loot", "fireworks",
    "firework_explosion", "banner_patterns", "writable_book_content", "map_id", "instrument"].map(name => [name, kept] as const),
  ...["item_name", "item_model", "unbreakable", "food", "max_stack_size", "max_damage", "enchantment_glint_override", "tooltip_display",
    "tooltip_style", "attribute_modifiers", "!attribute_modifiers", "profile", "suspicious_stew_effects", "charged_projectiles", "bees",
    "block_state", "bucket_entity_data", "axolotl/variant", "tropical_fish/pattern", "entity_data", "lock", "rarity", "enchantable",
    "damage_resistant", "equippable", "consumable", "use_cooldown", "use_remainder", "glider", "tool", "weapon", "death_protection",
    "note_block_sound", "recipes", "jukebox_playable", "painting/variant", "intangible_projectile"].map(name => [name, dropped] as const),
  ["custom_data", customData],
  ["custom_model_data", customData],
  ["can_break", adventure],
  ["can_place_on", adventure],
  ["custom_name", text],
  ["lore", (tag, field, scope) => { for (const line of list(tag)) text(line, field, scope); }],
  ...["enchantments", "stored_enchantments"].map(name => [name, ((tag, field, scope) => {
    const levels = child(tag, "levels") ?? tag;
    if (levels.type === "compound") enchantments([...levels.value.keys()].filter(key => key !== "show_in_tooltip"), field, scope);
  }) satisfies Check] as const),
  ["potion_contents", (tag, field, scope) => {
    if (tag.type !== "compound") return;
    for (const [key, value] of tag.value) {
      if (key === "potion") { if (plain(string(value) ?? "") === "luck") scope.add("dropped", `${field}（luck）`); }
      else scope.add(key === "custom_color" || key === "custom_effects" ? "dropped" : "unverified", `${field}（${key}）`);
    }
  }],
  ["written_book_content", (tag, field, scope) => {
    if (num(child(tag, "generation")) > 0) scope.add("dropped", `${field}（generation）`);
    for (const page of list(child(tag, "pages"))) text(child(page, "raw") ?? page, `${field}.pages`, scope);
  }],
  ["container", (tag, _field, scope) => scope.nested(tag)],
  ["bundle_contents", (tag, _field, scope) => scope.nested(tag)],
  ["block_entity_data", blockEntityData],
]);

/** Item tag keys before 1.20.5. Any other key is the map maker's own data. */
const TAG_KEYS = new Map<string, Check>([
  ...["Damage", "RepairCost", "title", "author", "resolved", "filtered_title", "filtered_pages", "Trim", "Fireworks", "Explosion",
    "map", "instrument"].map(name => [name, kept] as const),
  ...["SkullOwner", "AttributeModifiers", "CustomPotionColor", "custom_potion_effects", "CustomPotionEffects", "effects",
    "EntityTag", "BlockStateTag", "ChargedProjectiles"].map(name => [name, dropped] as const),
  ...["Unbreakable", "HideFlags", "generation", "Charged"].map(name => [name, ((tag, field, { add }) => {
    if (truthy(tag)) add("dropped", field);
  }) satisfies Check] as const),
  ...["LodestonePos", "LodestoneDimension", "LodestoneTracked", "Decorations", "Recipes", "BucketVariantTag", "Effects",
    "map_scale_direction", "map_to_lock", "DebugProperty"].map(name => [name, ((_tag, field, { add }) => add("unverified", field)) satisfies Check] as const),
  ["CustomModelData", customData],
  ["display", (tag, field, scope) => {
    if (tag.type !== "compound") return;
    for (const [key, value] of tag.value) {
      if (key === "Name") text(value, `${field}.Name`, scope);
      else if (key === "Lore") for (const line of list(value)) text(line, `${field}.Lore`, scope);
      else if (key === "MapColor") scope.add("dropped", `${field}.MapColor`);
      else if (key !== "color") scope.add("custom_data", `${field}.${key}`);
    }
  }],
  ...["CanDestroy", "CanPlaceOn"].map(name => [name, ((tag, field, { add }) => {
    if (list(tag).some(block => !/^[a-z0-9_.:/-]+$/.test(string(block) ?? ""))) add("adventure", field);
  }) satisfies Check] as const),
  ...["Enchantments", "StoredEnchantments"].map(name => [name, ((tag, field, scope) =>
    enchantments(list(tag).map(entry => string(child(entry, "id")) ?? "").filter(Boolean), field, scope)) satisfies Check] as const),
  ["Potion", (tag, field, { add }) => { if (plain(string(tag) ?? "") === "luck") add("dropped", `${field}（luck）`); }],
  ["BlockEntityTag", blockEntityData],
]);

/** Only a compound with an item ID is a stack. Component lists wrap the stack in `item`. */
function stackOf(tag: NbtTag): NbtCompound | undefined {
  const stack = child(tag, "item") ?? tag;
  return stack.type === "compound" && string(child(stack, "id")) ? stack : undefined;
}

/** Texts are restored with the differences that `text` names. */
const texts = new Set(["custom_name", "item_name", "lore"]);

function inspect(stack: NbtCompound, textFormat: TextFormat, { covered, looks }: ItemPlan, visit: Visit, within: string[]): Found {
  const found: Found = new Map();
  const id = string(child(stack, "id"))!;
  const scope: Scope = {
    text: textFormat,
    restored: field => covered.has(field),
    add: (kind, field) => { const fields = found.get(kind); if (fields) fields.add(field); else found.set(kind, new Set([field])); },
    nested: items => { for (const item of list(items)) visit(item, [...within, id]); },
  };
  const components = child(stack, "components");
  if (components?.type === "compound") for (const [key, value] of components.value) {
    const name = key.replace(/^(!?)minecraft:/, "$1");
    if (looks.has(key)) scope.add("appearance", key);
    if (covered.has(key)) { if (texts.has(name)) for (const part of name === "lore" ? list(value) : [value]) text(part, key, scope); }
    else (COMPONENTS.get(name) ?? ((_tag, field) => scope.add("unverified", field)))(value, key, scope);
  }
  const tag = child(stack, "tag");
  if (tag?.type === "compound") for (const [key, value] of tag.value) {
    if (looks.has(key)) scope.add("appearance", key);
    if (covered.has(key)) continue;
    if (key === "pages") {
      // The pages of a book and quill are plain strings.
      if (plain(id) === "written_book") for (const page of list(value)) text(page, "pages", scope);
    } else if (key === "Items" && /(^|_)bundle$/.test(plain(id))) scope.nested(value);
    else (TAG_KEYS.get(key) ?? customData)(value, key, scope);
  }
  return found;
}

/** Block entity fields that hold items: a list with slots, or one stack. */
const ITEM_LISTS = ["Items"];
const SINGLE_ITEMS = ["Book", "item", "RecordItem"];

/** Add the items of one chunk's containers and lecterns to the report. Returns the data to put back after Chunker ran. */
export function placedItemsInChunk(chunk: NbtCompound, dimension: string, worldDataVersion: number | undefined, report: PlacedItemReport, mappings?: MappingLookup): PlacedItemRestore[] {
  const version = num(child(chunk, "DataVersion"));
  const textFormat = textFormatFor(Number.isFinite(version) ? version : worldDataVersion);
  return blockEntities(chunk).flatMap(be => {
    const container = string(child(be, "id"));
    if (!container) return [];
    const stacks = [...ITEM_LISTS.flatMap(key => list(child(be, key))), ...SINGLE_ITEMS.flatMap(key => child(be, key) ?? [])]
      .flatMap(tag => stackOf(tag) ?? []);
    if (!stacks.length) return [];
    return addStacks(report, stacks, textFormat, { dimension, pos: [num(child(be, "x")), num(child(be, "y")), num(child(be, "z"))], container }, mappings);
  });
}

type Place = Pick<PlacedItemIssue, "dimension" | "pos" | "container">;

/** Add the item of one item frame entity to the report. `at.pos` is the block that holds the frame. */
export function placedItemInFrame(frame: NbtCompound, at: Place, worldDataVersion: number | undefined, report: PlacedItemReport, mappings?: MappingLookup): PlacedItemRestore[] {
  const item = child(frame, "Item");
  const stack = item && stackOf(item);
  return stack ? addStacks(report, [stack], textFormatFor(worldDataVersion), at, mappings) : [];
}

const slotOf = (tag: NbtTag): number | undefined => {
  const slot = num(child(tag, "Slot") ?? child(tag, "slot"));
  return Number.isFinite(slot) ? slot : undefined;
};
const nothing: ItemPlan = { restore: {}, covered: new Set(), looks: new Set() };

/** The stacks inside a stack by slot. A bundle keeps its stacks in order. */
function innerStacks(stack: NbtCompound): [number, NbtCompound][] {
  const components = child(stack, "components"), tag = child(stack, "tag");
  const inner = (name: string) => child(components, "minecraft:" + name) ?? child(components, name);
  return [inner("container"), inner("bundle_contents"), child(inner("block_entity_data"), "Items"), child(child(tag, "BlockEntityTag"), "Items"), child(tag, "Items")]
    .flatMap(items => list(items).flatMap((entry, index): [number, NbtCompound][] => {
      const found = stackOf(entry);
      return found ? [[slotOf(entry) ?? index, found]] : [];
    }));
}

function planStack(stack: NbtCompound, json: boolean, mappings: MappingLookup | undefined, plans: Map<NbtCompound, ItemPlan>): ItemRestore | undefined {
  const plan = planItem(stack, string(child(stack, "id"))!, json, mappings);
  plans.set(stack, plan);
  const nested = innerStacks(stack).flatMap(([slot, inner]): [number, ItemRestore][] => {
    const item = planStack(inner, json, mappings, plans);
    return item ? [[slot, item]] : [];
  });
  const restore = nested.length ? { ...plan.restore, nested } : plan.restore;
  return Object.keys(restore).length ? restore : undefined;
}

function stackIssues(stacks: readonly NbtCompound[], textFormat: TextFormat, at: Place, plans: ReadonlyMap<NbtCompound, ItemPlan>): PlacedItemIssue[] {
  // The same stack in several slots is one entry.
  const issues = new Map<string, PlacedItemIssue>();
  for (const stack of stacks) {
    const slot = num(child(stack, "Slot"));
    const visit: Visit = (tag, within) => {
      const current = stackOf(tag);
      if (!current) return;
      const item = string(child(current, "id"))!;
      for (const [kind, names] of inspect(current, textFormat, plans.get(current) ?? nothing, visit, within)) {
        const fields = [...names];
        const key = JSON.stringify([kind, item, within, fields]);
        const known = issues.get(key);
        if (known) { if (Number.isFinite(slot) && !known.slots?.includes(slot)) (known.slots ??= []).push(slot); }
        else issues.set(key, { kind, ...at, ...(Number.isFinite(slot) ? { slots: [slot] } : {}), item, ...(within.length ? { within } : {}), fields });
      }
    };
    visit(stack, []);
  }
  return [...issues.values()];
}

function addStacks(report: PlacedItemReport, stacks: readonly NbtCompound[], textFormat: TextFormat, at: Place, mappings: MappingLookup | undefined): PlacedItemRestore[] {
  report.containers++;
  report.items += stacks.length;
  const plans = new Map<NbtCompound, ItemPlan>();
  const restores = stacks.flatMap((stack): PlacedItemRestore[] => {
    const item = planStack(stack, textFormat === "json", mappings, plans), slot = slotOf(stack);
    if (!item) return [];
    return [{ dimension: at.dimension, pos: at.pos, ...(slot !== undefined && { slot }), item, lost: () => {
      const reported = new Set(stackIssues([stack], textFormat, at, plans).map(issue => JSON.stringify(issue)));
      report.issues.push(...stackIssues([stack], textFormat, at, new Map()).filter(issue => !reported.has(JSON.stringify(issue))));
    } }];
  });
  report.issues.push(...stackIssues(stacks, textFormat, at, plans));
  return restores;
}

/** Put the data back into the world that Chunker wrote, and report the data of stacks that are not there. */
export function restorePlacedItems(db: string, restores: readonly PlacedItemRestore[], scriptModule: string): void {
  const places = new Map<string, number>();
  const placeOf = ({ dimension, pos, slot }: PlacedItemRestore) => JSON.stringify([dimension, pos, slot]);
  for (const restore of restores) places.set(placeOf(restore), (places.get(placeOf(restore)) ?? 0) + 1);
  // Java allows several frames in one block and Bedrock one, so the stack there may be another one.
  const [unique, shared] = [restores.filter(entry => places.get(placeOf(entry)) === 1), restores.filter(entry => places.get(placeOf(entry)) !== 1)];
  const missing = editBlockEntities(db, unique.map(restore => ({ ...restore, apply: (be: NbtCompound) => restoreItem(blockEntityItem(be, restore.slot), restore.item, scriptModule) })));
  for (const { lost } of [...shared, ...missing]) lost();
}
