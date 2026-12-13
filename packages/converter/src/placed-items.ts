// Items stored in placed containers, lecterns (#842) and item frames (#852). Chunker converts them; this only reports what
// does not reach BE. What Chunker 1.21.0 keeps and drops was measured with BDS (poc/terrain-converter/container-items.servers.test.ts).
import {
  blockEntities, child, profileText, readJsonText, StringReader, textFormatFor,
  type NbtCompound, type NbtTag, type TextFormat,
} from "@je2be/core";

/**
 * emptied: the whole container arrives empty. frame_lost: the item frame itself disappears with its item. custom_data: data that the runtime's item conditions compare.
 * book_click: click actions in a written book. adventure: can_break / can_place_on. text: names, lore and pages that change.
 * dropped: other data known to be lost. unverified: data whose result has not been measured.
 */
export type PlacedItemIssueKind = "emptied" | "frame_lost" | "custom_data" | "book_click" | "adventure" | "text" | "dropped" | "unverified";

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

type Found = Map<PlacedItemIssueKind, Set<string>>;
type Visit = (item: NbtTag, within: string[]) => void;
interface Scope { text: TextFormat; add: (kind: PlacedItemIssueKind, field: string) => void; nested: (items: NbtTag | undefined) => void }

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
/** Saved books can hold raw line breaks inside JSON strings. Java reads them leniently. */
function parseJsonText(source: string): NbtTag | undefined {
  for (const json of [source, source.replaceAll("\r", "\\r").replaceAll("\n", "\\n")]) {
    try { return readJsonText(new StringReader(json)); } catch { /* try the next form */ }
  }
  return undefined;
}
function text(tag: NbtTag | undefined, field: string, scope: Scope): void {
  if (!tag) return;
  const value = scope.text === "json" && tag.type === "string" ? parseJsonText(tag.value) : tag;
  if (!value) { scope.add("unverified", `${field}（読み取れない JSON）`); return; }
  const { kinds, styles } = profileText(value);
  const changed = [...[...kinds].map(kind => CHANGED_KINDS.get(kind)), ...[...styles].map(style => CHANGED_STYLES.get(style))].filter(label => label !== undefined);
  if (changed.length) scope.add("text", `${field}（${changed.join("・")}）`);
  if (kinds.has("object")) scope.add("unverified", `${field}（object）`);
  if (styles.has("click") && field.includes("page")) scope.add("book_click", field);
}

/**
 * can_break / can_place_on. Up to 1.21.4 a predicate naming several blocks, and from 1.21.5 a list of predicates, makes
 * Chunker drop every item of the container. Otherwise the old form keeps plain block IDs and the new form is lost.
 */
function adventure(tag: NbtTag, field: string, { add }: Scope): void {
  if (tag.type === "list") { add("emptied", field); return; }
  const predicates = child(tag, "predicates");
  if (!predicates) { add("adventure", field); return; }
  for (const predicate of list(predicates)) {
    const blocks = child(predicate, "blocks");
    if (blocks?.type === "list") add("emptied", field);
    else if (blocks?.type !== "string" || blocks.value.startsWith("#")) add("adventure", field);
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

function inspect(stack: NbtCompound, textFormat: TextFormat, visit: Visit, within: string[]): Found {
  const found: Found = new Map();
  const id = string(child(stack, "id"))!;
  const scope: Scope = {
    text: textFormat,
    add: (kind, field) => { const fields = found.get(kind); if (fields) fields.add(field); else found.set(kind, new Set([field])); },
    nested: items => { for (const item of list(items)) visit(item, [...within, id]); },
  };
  const components = child(stack, "components");
  if (components?.type === "compound") for (const [key, value] of components.value) {
    const name = key.replace(/^(!?)minecraft:/, "$1");
    (COMPONENTS.get(name) ?? ((_tag, field) => scope.add("unverified", field)))(value, key, scope);
  }
  const tag = child(stack, "tag");
  if (tag?.type === "compound") for (const [key, value] of tag.value) {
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

/** Add the items of one chunk's containers and lecterns to the report. */
export function placedItemsInChunk(chunk: NbtCompound, dimension: string, worldDataVersion: number | undefined, report: PlacedItemReport): void {
  const version = num(child(chunk, "DataVersion"));
  const textFormat = textFormatFor(Number.isFinite(version) ? version : worldDataVersion);
  for (const be of blockEntities(chunk)) {
    const container = string(child(be, "id"));
    if (!container) continue;
    const stacks = [...ITEM_LISTS.flatMap(key => list(child(be, key))), ...SINGLE_ITEMS.flatMap(key => child(be, key) ?? [])]
      .flatMap(tag => stackOf(tag) ?? []);
    if (!stacks.length) continue;
    addStacks(report, stacks, textFormat, { dimension, pos: [num(child(be, "x")), num(child(be, "y")), num(child(be, "z"))], container });
  }
}

type Place = Pick<PlacedItemIssue, "dimension" | "pos" | "container">;

/** Add the item of one item frame entity to the report. `at.pos` is the block that holds the frame. */
export function placedItemInFrame(frame: NbtCompound, at: Place, worldDataVersion: number | undefined, report: PlacedItemReport): void {
  const item = child(frame, "Item");
  const stack = item && stackOf(item);
  if (stack) addStacks(report, [stack], textFormatFor(worldDataVersion), at, kind => kind === "emptied" ? "frame_lost" : kind);
}

function addStacks(report: PlacedItemReport, stacks: readonly NbtCompound[], textFormat: TextFormat, at: Place, kindOf = (kind: PlacedItemIssueKind) => kind): void {
  report.containers++;
  report.items += stacks.length;
  // The same stack in several slots is one entry.
  const issues = new Map<string, PlacedItemIssue>();
  for (const stack of stacks) {
    const slot = num(child(stack, "Slot"));
    const visit: Visit = (tag, within) => {
      const current = stackOf(tag);
      if (!current) return;
      const item = string(child(current, "id"))!;
      for (const [found, names] of inspect(current, textFormat, visit, within)) {
        const kind = kindOf(found);
        const fields = [...names];
        const key = JSON.stringify([kind, item, within, fields]);
        const known = issues.get(key);
        if (known) { if (Number.isFinite(slot) && !known.slots?.includes(slot)) (known.slots ??= []).push(slot); }
        else issues.set(key, { kind, ...at, ...(Number.isFinite(slot) ? { slots: [slot] } : {}), item, ...(within.length ? { within } : {}), fields });
      }
    };
    visit(stack, []);
  }
  report.issues.push(...issues.values());
}
