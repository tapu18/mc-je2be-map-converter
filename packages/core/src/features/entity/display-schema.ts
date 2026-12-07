import { nbt, type NbtTag } from "../../nbt/nbt.ts";

export const displayTypes = ["text_display", "item_display", "block_display"] as const;
export const isDisplayType = (type: string) => /^(?:minecraft:|je2be:)(?:text|item|block)_display$/.test(type);
export const displayFields = ["transformation", "billboard", "interpolation_duration", "teleport_duration", "start_interpolation", "brightness", "view_range", "shadow_radius", "shadow_strength", "glow_color_override", "text", "background", "shadow", "line_width", "text_opacity", "alignment", "see_through", "default_background", "item", "item_display", "block_state"] as const;
export const isDisplayField = (key: string): key is typeof displayFields[number] => (displayFields as readonly string[]).includes(key);

/**
 * Java 1.20–26.2 read `block_state` as `{Name, Properties}`; 26.3 reads `{id, properties}` and ignores `Name`.
 * Rewrites the older form into the 26.3 one with the older semantics: `Name` wins over `id`, and a missing `Name`
 * is plain air (its `Properties` dropped) (scenarios/convert/display-summon-legacy). Shared with saved entities of older worlds (#640).
 */
export function legacyDisplayBlockState(tag: NbtTag): NbtTag {
  if (tag.type !== "compound") return tag;
  const name = tag.value.get("Name");
  const properties = tag.value.get("Properties");
  if (name?.type !== "string") return nbt.compound({id: nbt.string("minecraft:air")});
  return nbt.compound({id: name, ...(properties?.type === "compound" ? {properties} : {})});
}
