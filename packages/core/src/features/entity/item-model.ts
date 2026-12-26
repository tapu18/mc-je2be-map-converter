import { child } from "../../java/world.ts";
import type { NbtTag } from "../../nbt/nbt.ts";

/**
 * The models a Java resource pack gives an item, by its model data (#1639). A string is a model of the pack, null shows
 * nothing, and `vanilla` is an item or block whose model the pack leaves as it is.
 */
export type ItemModelNode = string | null | { vanilla: string } | { error: string } | ItemModelRange | ItemModelSelect;
/** The last case whose threshold the number reaches. */
export interface ItemModelRange { by: "number"; index: number; scale: number; cases: [number, ItemModelNode][]; fallback: ItemModelNode }
/** The first case that lists the value. */
export interface ItemModelSelect { by: "string" | "flag" | "context"; index: number; cases: [string[], ItemModelNode][]; fallback: ItemModelNode }
/** By the ID of the item, or of its `item_model` component. */
export type ItemModels = Readonly<Record<string, ItemModelNode>>;

export type Vector = [number, number, number];
/** Where a display shows its model. The offset is in Java blocks, in the frame of the display. */
export interface ModelPlacement { context: string; offset: Vector; scale: Vector }
export interface PackDisplayModel extends ModelPlacement { pack: string }

const listed = (data: NbtTag | undefined, key: string, index: number): NbtTag["value"] | undefined => {
  const tag = child(data, key);
  if (tag?.type === "list") return tag.value[index]?.value;
  return tag?.type === "byteArray" ? tag.value[index] : undefined;
};

/** Pick the model by the model data of a stack: the component, or the number of Java before 1.21.4. Missing model data counts as 0, false and no string, as in Java. */
export function selectItemModel(root: ItemModelNode, data: NbtTag | undefined, context: string): Exclude<ItemModelNode, ItemModelRange | ItemModelSelect> {
  let node = root;
  while (node !== null && typeof node === "object" && "by" in node) {
    if (node.by === "number") {
      const raw = Number((data && data.type !== "compound" ? data.value : listed(data, "floats", node.index)) ?? 0);
      const value = Number.isNaN(raw) ? 0 : raw * node.scale;
      const reached: [number, ItemModelNode] | undefined = node.cases.filter(([threshold]) => threshold <= value).at(-1);
      node = reached ? reached[1] : node.fallback;
    } else {
      const value = node.by === "context" ? context : node.by === "flag" ? String(Boolean(Number(listed(data, "flags", node.index) ?? 0))) : listed(data, "strings", node.index);
      const chosen: [string[], ItemModelNode] | undefined = node.cases.find(([when]) => when.some(v => v === value));
      node = chosen ? chosen[1] : node.fallback;
    }
  }
  return node as Exclude<ItemModelNode, ItemModelRange | ItemModelSelect>;
}
