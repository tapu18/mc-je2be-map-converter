import { numberListsToArrays, type NbtCompound, type NbtTag } from "@je2be/core/host";

// Java 1.20.5 to 1.21.4 turn lists of bytes, ints or longs in the `custom_data` of an item into arrays when they load it, and
// treat the item conditions of commands the same way. Conditions on NBT keep their lists, and then do not match (#1619).

let arrays = false;
/** Whether the converted world comes from one of these versions. */
export const setItemListArrays = (on: boolean): void => { arrays = on; };

/** `custom_data` as the Java version of the world holds it. */
export const heldCustomData = (tag: NbtTag): NbtTag => arrays ? numberListsToArrays(tag) : tag;

/** Brings the `custom_data` among the components of a stack into the form that Java holds. */
export function settleItemLists(components: NbtTag | undefined): void {
  if (!arrays || components?.type !== "compound") return;
  const key = "minecraft:custom_data", data = components.value.get(key);
  if (data) components.value.set(key, heldCustomData(data));
}
