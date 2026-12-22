// What Java's `name=` compares: the plain text of CustomName, or else the English name of the entity (#1210).
import type { ArgumentValue, EntitySelector } from "../../command/arguments.ts";
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import type { NbtTag } from "../../nbt/nbt.ts";
import type { ExecutionHost, RuntimeEntity } from "../../runtime/context.ts";
import { componentChildren, unwrapElement } from "../text/component.ts";

/** Names that are not the ID in title case. Checked against Java's language file by packages/bridge/src/java-default-health.servers.test.ts. */
const entityNames: Readonly<Record<string, string>> = {
  breeze_wind_charge: "Wind Charge", chest_minecart: "Minecart with Chest", command_block_minecart: "Minecart with Command Block",
  egg: "Thrown Egg", ender_pearl: "Thrown Ender Pearl", experience_bottle: "Thrown Bottle o' Enchanting",
  furnace_minecart: "Minecart with Furnace", hopper_minecart: "Minecart with Hopper", spawner_minecart: "Minecart with Monster Spawner",
  tnt: "Primed TNT", tnt_minecart: "Minecart with TNT",
};
const itemNames: Readonly<Record<string, string>> = {
  beef: "Raw Beef", chest_minecart: "Minecart with Chest", chicken: "Raw Chicken", cod: "Raw Cod",
  command_block_minecart: "Minecart with Command Block", comparator: "Redstone Comparator", cooked_beef: "Steak",
  creeper_banner_pattern: "Creeper Charge Banner Pattern", flower_banner_pattern: "Flower Charge Banner Pattern",
  mojang_banner_pattern: "Thing Banner Pattern", piglin_banner_pattern: "Snout Banner Pattern", skull_banner_pattern: "Skull Charge Banner Pattern",
  deepslate_lapis_ore: "Deepslate Lapis Lazuli Ore", disc_fragment_5: "Disc Fragment", dragon_breath: "Dragon's Breath",
  ender_eye: "Eye of Ender", experience_bottle: "Bottle o' Enchanting", filled_map: "Map", furnace_minecart: "Minecart with Furnace",
  hay_block: "Hay Bale", hopper_minecart: "Minecart with Hopper", jack_o_lantern: "Jack o'Lantern", jigsaw: "Jigsaw Block",
  lapis_block: "Block of Lapis Lazuli", lapis_ore: "Lapis Lazuli Ore", leather_chestplate: "Leather Tunic", leather_helmet: "Leather Cap",
  leather_leggings: "Leather Pants", map: "Empty Map", mutton: "Raw Mutton", porkchop: "Raw Porkchop", quartz: "Nether Quartz",
  rabbit: "Raw Rabbit", rabbit_foot: "Rabbit's Foot", redstone: "Redstone Dust", repeater: "Redstone Repeater", salmon: "Raw Salmon",
  slime_ball: "Slimeball", smooth_quartz: "Smooth Quartz Block", spawner: "Monster Spawner", tnt: "TNT", tnt_minecart: "Minecart with TNT",
  turtle_helmet: "Turtle Shell", vine: "Vines", waxed_copper_block: "Waxed Block of Copper", writable_book: "Book and Quill",
};
/** Item names by the form of the ID; `$1` is put in title case. */
const itemNameForms: readonly [RegExp, string][] = [
  [/^music_disc_/, "Music Disc"], [/^(\w+)_smithing_template$/, "$1"],
  [/^(axolotl|cod|pufferfish|salmon|sulfur_cube|tadpole|tropical_fish)_bucket$/, "Bucket of $1"],
  [/^(amethyst|bamboo|coal|copper|diamond|emerald|gold|iron|netherite|quartz|raw_copper|raw_gold|raw_iron|redstone|resin|stripped_bamboo)_block$/, "Block of $1"],
];
const smallWords = new Set(["of", "the", "with", "and", "on", "a"]);
const titleCase = (id: string) => id.split("_").map((word, index) =>
  index && smallWords.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
const path = (id: string) => id.replace(/^minecraft:/, "");
const chestBoat = (id: string) => /_chest_(?:boat|raft)$/.test(id) ? `${titleCase(id.replace("_chest_", "_"))} with Chest` : undefined;

/** Java's English name of an entity type, for types whose name does not depend on their data. */
export const javaEntityName = (type: string): string => entityNames[path(type)] ?? chestBoat(path(type)) ?? titleCase(path(type));

/** Java's English name of an item without an `item_name` component. */
export function javaItemName(id: string): string {
  const name = itemNames[path(id)] ?? chestBoat(path(id));
  if (name) return name;
  for (const [form, text] of itemNameForms) {
    const match = form.exec(path(id));
    if (match) return text.replace("$1", titleCase(match[1] ?? ""));
  }
  return titleCase(path(id));
}

/** The names Java can give to types whose name depends on data that the runtime does not read. */
const variableEntityNames: Readonly<Record<string, RegExp>> = {
  "minecraft:villager": /^(?:Villager|Armorer|Butcher|Cartographer|Cleric|Farmer|Fisherman|Fletcher|Leatherworker|Librarian|Mason|Nitwit|Shepherd|Toolsmith|Weaponsmith)$/,
  "minecraft:boat": / (?:Boat|Raft)$/,
  "minecraft:chest_boat": / (?:Boat|Raft) with Chest$/,
  "minecraft:falling_block": /^Falling /,
};
const variableItemNames: Readonly<Record<string, RegExp>> = {
  "minecraft:potion": /Potion|Water Bottle/, "minecraft:splash_potion": /Potion|Water Bottle/, "minecraft:lingering_potion": /Potion|Water Bottle/,
  "minecraft:tipped_arrow": /Arrow/, "minecraft:player_head": /Head$/, "minecraft:shield": /Shield$/, "minecraft:compass": /Compass$/,
};

/** The text Java's server shows for a component, or undefined when it depends on translations or sprites. */
function plainText(tag: NbtTag): string | undefined {
  if (tag.type === "string") return tag.value;
  if (tag.type === "list") return joined(tag.value.map(unwrapElement));
  if (tag.type !== "compound") return typeof tag.value === "number" || typeof tag.value === "bigint" ? String(tag.value) : undefined;
  const {value} = tag;
  // An unresolved score or NBT component is empty; a key binding or selector shows as it is written.
  const content = value.get("text") ?? (value.has("translate") ? undefined : value.get("keybind") ?? value.get("selector"));
  const own = content ? plainText(content) : !value.has("translate") && (value.has("score") || value.has("nbt")) ? "" : undefined;
  const children = joined(componentChildren(tag));
  return own === undefined || children === undefined ? undefined : own + children;
}
function joined(parts: readonly NbtTag[]): string | undefined {
  const texts = parts.map(plainText);
  return texts.includes(undefined) ? undefined : texts.join("");
}

const unavailable = (reason: string) => ({error: `unsupported entity selection: name= cannot read ${reason}`});

function matchesText(tag: NbtTag, wanted: string, source: string): boolean | {error: string} {
  const text = plainText(tag);
  return text === undefined ? unavailable(`the text of ${source}`) : text === wanted;
}

function matchesItemName(host: ExecutionHost | undefined, entity: RuntimeEntity, wanted: string): boolean | {error: string} {
  const read = (...keys: string[]) => host?.readEntityItemNbt?.(entity.id, ["Item", ...keys].map(key => ({kind: "key", key})));
  // Java 26.3 ignores the custom_name of a dropped stack here.
  const named = read("components", "minecraft:item_name");
  if (!named?.ok) return unavailable(`the item of minecraft:item${named ? `: ${named.error}` : ""}`);
  if (named.values[0]) return matchesText(named.values[0], wanted, "item_name");
  const id = read("id");
  if (!id?.ok) return unavailable(`the item of minecraft:item${id ? `: ${id.error}` : ""}`);
  if (id.values[0]?.type !== "string") return false;
  const item = id.values[0].value;
  if (variableItemNames[item]?.test(wanted)) return unavailable(`the name of ${item}`);
  return !variableItemNames[item] && javaItemName(item) === wanted;
}

/** Whether Java's name of the entity is `wanted`, or why the runtime cannot tell. */
export function matchesEntityName(host: ExecutionHost | undefined, entity: RuntimeEntity, wanted: string): boolean | {error: string} {
  if (entity.type === "minecraft:player") return entity.name === wanted;
  const custom = host?.readEntityField?.(entity.id, "CustomName");
  if (!custom) return unavailable("CustomName from the host");
  if ("error" in custom) return {error: custom.error};
  if (custom.value) return matchesText(custom.value, wanted, "CustomName");
  if (entity.type === "minecraft:item") return matchesItemName(host, entity, wanted);
  const variable = variableEntityNames[entity.type];
  if (variable) return variable.test(wanted) ? unavailable(`the name of ${entity.type}`) : false;
  return javaEntityName(entity.type) === wanted;
}

const selectorType = ({arguments: args}: EntitySelector) => {
  for (const {key, value, negated} of args) if (key === "type" && !negated && value.kind === "resource" && !value.tag) return value.id;
};

/** Whether `name=` can meet an entity other than a player, whose name BE compares differently. */
export const namesNonPlayers = (selector: EntitySelector): boolean => selector.arguments.some(({key}) => key === "name")
  && !["a", "p", "r"].includes(selector.variable) && selectorType(selector) !== "minecraft:player";

/** The types that `selector` can select and whose nameless entities may have the wanted name, unreadable by the runtime. */
function unreadableNames(selector: EntitySelector): string[] {
  if (!namesNonPlayers(selector)) return [];
  const type = selectorType(selector), found = new Set<string>();
  const wanted = selector.arguments.flatMap(({key, value}) => key === "name" && value.kind === "string" ? [value.value] : []);
  const covers = (id: string) => type === undefined || type === id;
  for (const name of wanted) {
    for (const [id, form] of Object.entries(variableEntityNames)) if (covers(id) && form.test(name)) found.add(id);
    if (covers("minecraft:item")) for (const [id, form] of Object.entries(variableItemNames)) if (form.test(name)) found.add(`minecraft:item (${path(id)})`);
  }
  return [...found];
}

/** Selectors whose `name=` the runtime may fail to compare, through `return run` nesting. */
export function selectorNameWarnings(ir: CommandIR): string[] {
  const holes = ir.macro?.arguments ?? [];
  const open = (node: ParsedNode) => holes.some(hole => hole.start < node.end && hole.end > node.start);
  const found = new Set<string>();
  for (let line: CommandIR | undefined = ir; line; line = line.command?.run) {
    for (const node of [...line.context.flatMap(step => step.nodes), ...line.command?.nodes ?? []]) {
      const value: ArgumentValue | undefined = node.value;
      if (value?.kind === "selector" && !open(node)) for (const type of unreadableNames(value.selector)) found.add(type);
    }
  }
  return found.size ? [`name=: the runtime cannot read the Java name of ${[...found].join(", ")} without a CustomName; the line fails when it meets one`] : [];
}
