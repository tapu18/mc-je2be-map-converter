import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";

// Banners (#1468). Bedrock has one item for all colors: the color is its data value, which no script can set or read. A loot
// table of the pack makes the colors, and the translation key of a stack tells them apart. Only a structure can add patterns.
// Measured in poc/item-frame/banner.servers.test.ts.

/** By Java's dye number. Bedrock counts from the other end. */
const colors = ["white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray", "light_gray", "cyan", "purple", "blue", "brown", "green", "red", "black"];
/** Colors whose name differs in Bedrock's translation keys. */
const keyNames: Record<string, string> = {light_blue: "lightBlue", light_gray: "silver"};
export const bedrockBanner = "minecraft:banner";
const bannerIds = colors.map(color => `minecraft:${color}_banner`);
const byKey = new Map(colors.map((color, index) => [`item.banner.${keyNames[color] ?? color}.name`, bannerIds[index]!]));

/** Bedrock's data value of a Java banner item, or undefined for another item. */
export function bannerData(javaId: string): number | undefined {
  const index = bannerIds.indexOf(javaId);
  return index < 0 ? undefined : 15 - index;
}
/** The Java ID of a Bedrock banner by the translation key of its stack. */
export const bannerOfKey = (localizationKey: string): string | undefined => byKey.get(localizationKey);

/** The path that scripts name. It gives one banner of each color. */
export const bannerTablePath = "je2be/banners";
export const bannerTable = () => ({pools: colors.map((_, data) => ({rolls: 1, entries: [{type: "item", name: bedrockBanner, weight: 1, functions: [{function: "set_data", data}]}]}))});

/** Pattern codes that Java up to 1.20.4 and Bedrock share. */
const codes = new Map(Object.entries({
  b: "base", bl: "square_bottom_left", br: "square_bottom_right", tl: "square_top_left", tr: "square_top_right",
  bs: "stripe_bottom", ts: "stripe_top", ls: "stripe_left", rs: "stripe_right", cs: "stripe_center", ms: "stripe_middle",
  drs: "stripe_downright", dls: "stripe_downleft", ss: "small_stripes", cr: "cross", sc: "straight_cross",
  bt: "triangle_bottom", tt: "triangle_top", bts: "triangles_bottom", tts: "triangles_top",
  ld: "diagonal_left", rd: "diagonal_up_right", lud: "diagonal_up_left", rud: "diagonal_right", mc: "circle", mr: "rhombus",
  vh: "half_vertical", hh: "half_horizontal", vhr: "half_vertical_right", hhb: "half_horizontal_bottom", bo: "border", cbo: "curly_border",
  gra: "gradient", gru: "gradient_up", bri: "bricks", glb: "globe", cre: "creeper", sku: "skull", flo: "flower", moj: "mojang", pig: "piglin",
}).map(([code, name]) => [code, "minecraft:" + name]));
const bedrockCodes = new Map([...[...codes].map(([code, id]): [string, string] => [id, code]), ["minecraft:flow", "flw"], ["minecraft:guster", "gus"]]);

export const patternsKey = "minecraft:banner_patterns", tooltipKey = "minecraft:tooltip_display", oldTooltipKey = "minecraft:hide_additional_tooltip";
const field = (tag: NbtTag, key: string) => tag.type === "compound" ? tag.value.get(key) : undefined;
const namespaced = (id: string) => id.includes(":") ? id : "minecraft:" + id;

/** `banner_patterns` as Java saves it. Undefined for a pattern that Bedrock does not have, or that is not named by an ID. */
export function bannerPatterns(value: NbtTag): NbtTag | undefined {
  if (value.type !== "list") return;
  const layers: NbtTag[] = [];
  for (const layer of value.value) {
    const color = field(layer, "color"), pattern = field(layer, "pattern");
    if (color?.type !== "string" || !colors.includes(color.value) || pattern?.type !== "string" || !bedrockCodes.has(namespaced(pattern.value))) return;
    layers.push(nbt.compound({color, pattern: nbt.string(namespaced(pattern.value))}));
  }
  return nbt.list("compound", layers);
}

/** `tooltip_display` with full component IDs. */
export function bannerTooltip(value: NbtTag): NbtTag | undefined {
  const hidden = field(value, "hidden_components");
  if (value.type !== "compound" || hidden && hidden.type !== "list") return;
  if (!hidden) return value;
  const ids = hidden.value.map(id => id.type === "string" ? nbt.string(namespaced(id.value)) : undefined);
  return ids.every(id => id !== undefined) ? nbt.compound({...Object.fromEntries(value.value), hidden_components: nbt.list("string", ids)}) : undefined;
}

/** The `Patterns` of a Bedrock banner item, from a value of `bannerPatterns`. */
export const bedrockPatterns = (patterns: NbtTag): NbtTag => nbt.list("compound", (patterns.type === "list" ? patterns.value : []).map(layer => nbt.compound({
  Color: nbt.int(15 - colors.indexOf(field(layer, "color")!.value as string)), Pattern: nbt.string(bedrockCodes.get(field(layer, "pattern")!.value as string)!),
})));

/**
 * The parts of a banner's item `tag` up to Java 1.20.4 that have components of their own, and the rest of the tag. Undefined
 * when there are none, or when the tag also has parts that this does not convert.
 */
export function legacyBannerTag(javaId: string, tag: NbtCompound): {components: [key: string, value: NbtTag][]; rest: NbtCompound} | undefined {
  const block = tag.value.get("BlockEntityTag"), flags = tag.value.get("HideFlags");
  if (bannerData(namespaced(javaId)) === undefined || !block && !flags) return;
  const components: [string, NbtTag][] = [], rest = nbt.compound(new Map(tag.value));
  if (block) {
    const patterns = field(block, "Patterns");
    if (block.type !== "compound" || [...block.value.keys()].some(key => key !== "Patterns" && key !== "id") || patterns && patterns.type !== "list") return;
    // Java drops a layer without a known code, and takes white for a color that does not exist.
    const layers = (patterns?.value ?? []).flatMap(layer => {
      const code = field(layer, "Pattern")?.value, pattern = typeof code === "string" ? codes.get(code) : undefined;
      return pattern ? [nbt.compound({color: nbt.string(colors[Number(field(layer, "Color")?.value)] ?? "white"), pattern: nbt.string(pattern)})] : [];
    });
    if (layers.length) components.push([patternsKey, nbt.list("compound", layers)]);
    rest.value.delete("BlockEntityTag");
  }
  if (flags) {
    // 1 and 64 leave traces in other components. The rest only hides components that a convertible tag does not have.
    if (typeof flags.value !== "number" || flags.value & (1 | 64)) return;
    if (flags.value & 32) components.push([oldTooltipKey, nbt.compound({})]);
    rest.value.delete("HideFlags");
  }
  return {components, rest};
}

/** Java 1.21.5 lists what `hide_additional_tooltip` hid. Only for a banner, whose patterns are all it can hide here. */
export function upgradeBannerTooltip(tag: NbtTag): NbtTag {
  if (tag.type === "list") {
    const value = tag.value.map(upgradeBannerTooltip);
    return value.some((entry, index) => entry !== tag.value[index]) ? {...tag, value} : tag;
  }
  if (tag.type !== "compound") return tag;
  let changed = false;
  const value = new Map([...tag.value].map(([key, child]): [string, NbtTag] => {
    const next = upgradeBannerTooltip(child);
    changed ||= next !== child;
    return [key, next];
  }));
  const id = value.get("id"), components = value.get("components");
  const old = [oldTooltipKey, "hide_additional_tooltip"].find(key => components?.type === "compound" && components.value.has(key));
  if (id?.type === "string" && bannerData(namespaced(id.value)) !== undefined && components?.type === "compound" && old) {
    const next = nbt.compound(new Map(components.value)), patterns = next.value.get(patternsKey) ?? next.value.get("banner_patterns");
    next.value.delete(old);
    if (patterns?.type === "list" && patterns.value.length) next.value.set(tooltipKey, nbt.compound({hidden_components: nbt.list("string", [nbt.string(patternsKey)])}));
    if (next.value.size) value.set("components", next); else value.delete("components");
    changed = true;
  }
  return changed ? {type: "compound", value} : tag;
}

/** Names the structure that shows this banner in a frame, whatever else the stack holds. */
export const bannerLook = (javaId: string, patterns: NbtTag | undefined): NbtTag =>
  patterns?.type === "list" && patterns.value.length ? nbt.compound({id: nbt.string(javaId), patterns}) : nbt.string(javaId);
