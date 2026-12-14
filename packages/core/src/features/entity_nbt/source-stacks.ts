import { isEarlierJavaRelease } from "../../command/java-release.ts";
import { VANILLA_ITEM_KEYS } from "../../command/legacy-item-keys.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { bedrockItemName } from "../item/name.ts";
import { legacySelectorNbt } from "./equipment.ts";

// Item stacks in the `nbt` of predicate files, which command normalization does not reach (#914).

/**
 * Internal component: the name a Bedrock stack shows, with format codes. `custom_name` and the old `display.Name` are
 * compared through it, so Java texts that Bedrock shows alike are equal here.
 */
export const nameTagComponent = "je2be:name_tag";
const customData = "minecraft:custom_data", customModelData = "minecraft:custom_model_data";

/** What an item `tag` up to Java 1.20.4 tests, in the form the runtime holds converted stacks. */
export function legacyItemTag(tag: NbtCompound): {model?: number; name?: string; data?: NbtCompound} {
  const result: {model?: number; name?: string; data?: NbtCompound} = {}, data = nbt.compound({});
  if (!tag.value.size) throw Error("unsupported legacy item NBT {}");
  for (const [key, value] of tag.value) {
    if (key === "CustomModelData") {
      if (value.type !== "int" || Math.fround(value.value) !== value.value) throw Error("unsupported legacy item NBT CustomModelData value");
      result.model = value.value;
    } else if (key === "display") {
      const text = value.type === "compound" && value.value.size === 1 ? value.value.get("Name") : undefined;
      const name = text?.type === "string" ? bedrockItemName(text, true) : undefined;
      if (name === undefined) throw Error("unsupported legacy item NBT display; only a static Name is compared");
      result.name = name;
    } else if (VANILLA_ITEM_KEYS.has(key)) throw Error(`unsupported legacy item NBT ${key}`);
    else data.value.set(key, value);
  }
  if (data.value.size) result.data = data;
  return result;
}

function convertStack(stack: NbtTag, sourceVersion: string): NbtTag {
  if (stack.type !== "compound") return stack;
  const result = new Map(stack.value), legacy = isEarlierJavaRelease(sourceVersion, "1.20.5");
  const components = result.get(legacy ? "tag" : "components");
  if (legacy) {
    const count = result.get("Count");
    // Java compares names and tag types, so a stack of that version never has these (measured for count on 1.20.4).
    if (result.has("count") || result.has("components") || count && count.type !== "byte") throw Error("unsupported stack field that Java up to 1.20.4 never stores");
    if (count?.type === "byte") { result.delete("Count"); result.set("count", nbt.int(count.value)); }
  }
  if (components?.type !== "compound") return {type: "compound", value: result};
  if (legacy) {
    const {model, name, data} = legacyItemTag(components);
    result.delete("tag");
    result.set("components", nbt.compound({...(model !== undefined && {[customModelData]: nbt.compound({floats: nbt.list("float", [nbt.float(model)])})}),
      ...(name !== undefined && {[nameTagComponent]: nbt.string(name)}), ...(data && {[customData]: data})}));
    return {type: "compound", value: result};
  }
  const converted = new Map(components.value);
  const model = converted.get(customModelData);
  // Before 1.21.4 the component was one number, which is held as the only float.
  if (model?.type === "int") {
    if (Math.fround(model.value) !== model.value) throw Error("unsupported custom_model_data value");
    converted.set(customModelData, nbt.compound({floats: nbt.list("float", [nbt.float(model.value)])}));
  }
  result.set("components", {type: "compound", value: converted});
  return {type: "compound", value: result};
}

/** Rewrite the stacks of a predicate's `nbt` from the Java version it was written for. Throws on values the runtime cannot compare. */
export function sourceStacks(pattern: NbtCompound, sourceVersion: string): NbtCompound {
  const value = new Map([...pattern.value].map(([key, tag]): [string, NbtTag] => {
    if (key === "Item" || key === "SelectedItem") return [key, convertStack(tag, sourceVersion)];
    if (key === "Inventory" && tag.type === "list") return [key, {...tag, value: tag.value.map(stack => convertStack(stack, sourceVersion))}];
    return [key, key === "equipment" && tag.type === "compound"
      ? {type: "compound", value: new Map([...tag.value].map(([slot, stack]) => [slot, convertStack(stack, sourceVersion)]))} : tag];
  }));
  const converted: NbtCompound = {type: "compound", value};
  return isEarlierJavaRelease(sourceVersion, "1.21.5") ? legacySelectorNbt(converted) : converted;
}
