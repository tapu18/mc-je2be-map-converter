import { child } from "../../java/world.ts";
import type { NbtCompound } from "../../nbt/nbt.ts";
import { selectItemModel, type ItemModels, type ModelPlacement, type PackDisplayModel, type Vector } from "./item-model.ts";

export const displayModelProperty = "je2be:display_model";
export const modelDisplayKinds = ["item_display", "block_display"] as const;

const blockTextures = new Map([
  ["stone", "stone"], ["cobblestone", "cobblestone"], ["dirt", "dirt"],
  ["oak_planks", "planks_oak"], ["oak_slab", "planks_oak"], ["oak_log", "log_oak"],
  ["gold_block", "gold_block"], ["emerald_block", "emerald_block"],
]);
const itemTextures = new Map([
  ["diamond", "diamond"], ["diamond_sword", "diamond_sword"], ["apple", "apple"],
  ["stick", "stick"], ["iron_ingot", "iron_ingot"],
]);

type Face = "north" | "south" | "east" | "west" | "up" | "down";
export interface DisplayModel {
  texture: string;
  origin: Vector;
  size: Vector;
  faces?: Face[];
  endTexture?: string;
  ends?: Face[];
}

const allFaces: Face[] = ["north", "south", "east", "west", "up", "down"];
const logEnds: Record<string, Face[]> = {
  x: ["east", "west"], y: ["up", "down"], z: ["north", "south"],
};
const air = new Set(["air", "cave_air", "void_air"]);
const vector = (transform: NbtCompound, key: string) => {
  const tag = child(transform, key);
  return tag?.type === "list" ? tag.value.map(t => Number(t.value)) : [];
};

/** The Bedrock texture of a vanilla Java texture such as `block/stone`, for the few the catalog knows. */
export function vanillaTexture(path: string): string | undefined {
  if (path === "block/oak_log_top") return "textures/blocks/log_oak_top";
  const [folder, name] = path.split("/") as [string, string | undefined];
  const texture = (folder === "block" ? blockTextures : folder === "item" ? itemTextures : undefined)?.get(name ?? "");
  return texture && `textures/${folder}s/${texture}`;
}

/** The translation and scale of a display, or undefined outside the limits of baked geometry and its culling bounds. */
function bakedTransform(transform: NbtCompound): { translation: number[]; scale: number[] } | undefined {
  const translation = vector(transform, "translation"), scale = vector(transform, "scale");
  return translation.every(n => Math.abs(n) <= 64) && scale.every(n => n > 0 && n <= 64) ? {translation, scale} : undefined;
}

/** What a baked model leaves out of the transformation and the facing of a display. */
function placementWarnings(value: NbtCompound, baked: boolean): string[] {
  const warnings: string[] = [], transform = child(value, "transformation");
  if (transform?.type === "compound") {
    if (!baked) warnings.push("transformation の平行移動が ±64 または拡大率が (0, 64] の範囲外のため、モデルの既定の位置・大きさで描画");
    for (const key of ["left_rotation", "right_rotation"]) {
      if (vector(transform, key).some((n, i) => n !== (i === 3 ? 1 : 0))) warnings.push(`transformation.${key} の回転は保持するが描画には反映しない`);
    }
  }
  if (child(value, "billboard")?.value !== "fixed") warnings.push("billboard は fixed の向きで描画");
  return warnings;
}

/**
 * The finite catalog of Bedrock assets the generated pack can project from normalized display NBT.
 * `packed` is a model of the world's resource pack, and `item` the entry of `itemModels` that decided it (#1639).
 */
export function displayModel(type: string, value: NbtCompound, itemModels?: ItemModels): { model?: DisplayModel; packed?: PackDisplayModel; item?: { id: string; placement: ModelPlacement }; warnings: string[] } {
  const warnings: string[] = [];
  const itemDisplay = type.endsWith(":item_display");
  const source = child(value, itemDisplay ? "item" : "block_state");
  const id = (source?.type === "string" ? source : child(source, "id"))?.value;
  if (typeof id !== "string" || air.has(id.replace(/^minecraft:/, ""))) return {warnings};

  const components = itemDisplay ? child(source, "components") : undefined;
  const override = child(components, "minecraft:item_model");
  const named = override?.type === "string" ? override.value : id;
  const itemId = named.includes(":") ? named : `minecraft:${named}`;
  const node = itemDisplay && itemModels && Object.hasOwn(itemModels, itemId) ? itemModels[itemId] : undefined;
  let modelId = named;
  if (node !== undefined) {
    const transform = child(value, "transformation");
    const baked = transform?.type === "compound" ? bakedTransform(transform) : undefined;
    const placement: ModelPlacement = {
      context: String(child(value, "item_display")?.value ?? "none"),
      offset: (baked?.translation ?? [0, 0, 0]) as Vector, scale: (baked?.scale ?? [1, 1, 1]) as Vector,
    };
    // A `tag` from before 1.20.5 that has no conversion stays as it is, and Java 1.20.4 adds `Damage` to every tool (#824).
    const data = child(components, "minecraft:custom_model_data") ?? child(child(source, "tag"), "CustomModelData");
    const item = {id: itemId, placement}, chosen = selectItemModel(node, data, placement.context);
    if (chosen === null) return {item, warnings};
    if (typeof chosen === "string") return {item, packed: {pack: chosen, ...placement}, warnings: placementWarnings(value, baked !== undefined)};
    if ("error" in chosen) return {item, warnings: [`${itemId} のリソースパックのモデルは生成対象外: ${chosen.error}`]};
    modelId = chosen.vanilla;
  }
  const name = modelId.replace(/^minecraft:/, "");
  const texture = itemDisplay ? itemTextures.get(name) : undefined;
  const block = blockTextures.get(name);
  if (!texture && !block) return {warnings: [`${modelId} のモデルは生成対象外`]};
  const model: DisplayModel = texture
    ? {texture: `textures/items/${texture}`, origin: [-8, -8, 0], size: [16, 16, 0], faces: ["north", "south"]}
    : {texture: `textures/blocks/${block}`, origin: itemDisplay ? [-8, -8, -8] : [-16, 0, 0], size: [16, 16, 16]};
  if (itemDisplay) {
    const context = child(value, "item_display")?.value;
    if (context !== "none") warnings.push(`item_display=${context} の姿勢はベースモデルで近似`);
    if (components?.type === "compound") for (const [component, tag] of components.value) {
      // Custom data has no vanilla visual effect. A false override leaves the base texture unenchanted.
      if (component === "minecraft:custom_data" || component === "minecraft:item_model" && tag.type === "string") continue;
      if (component === "minecraft:enchantment_glint_override" && tag.type === "byte" && tag.value === 0) continue;
      warnings.push(`アイテム成分 ${component} は保持するが描画には反映しない`);
    }
    if (child(source, "tag")) warnings.push("旧形式のアイテム tag は保持するが描画には反映しない");
  }

  const properties = child(source, "properties");
  if (properties?.type === "compound") for (const [key, tag] of properties.value) {
    if (name === "oak_log" && key === "axis" && typeof tag.value === "string" && Object.hasOwn(logEnds, tag.value)) continue;
    if (name === "oak_slab" && key === "type" && ["top", "bottom", "double"].some(v => v === tag.value)) continue;
    if (name === "oak_slab" && key === "waterlogged" && tag.value === "false") continue;
    warnings.push(`ブロック状態 ${id} ${key}=${String(tag.value)} は保持するが描画には反映しない`);
  }
  if (name === "oak_log") {
    const axis = child(properties, "axis")?.value;
    model.ends = typeof axis === "string" && Object.hasOwn(logEnds, axis) ? logEnds[axis]! : logEnds.y!;
    model.faces = allFaces.filter(face => !model.ends!.includes(face));
    model.endTexture = "textures/blocks/log_oak_top";
    if (axis === "x" || axis === "z") warnings.push(`oak_log axis=${axis} は木口の面を合わせ、樹皮の向きは既定の向きで描画`);
  }
  if (name === "oak_slab") {
    const slab = child(properties, "type")?.value;
    if (slab !== "double") {
      model.size[1] = 8;
      if (slab === "top") model.origin[1] += 8;
    }
  }

  const transform = child(value, "transformation");
  const baked = transform?.type === "compound" ? bakedTransform(transform) : undefined;
  if (baked) for (const axis of [0, 1, 2] as const) {
    model.origin[axis] = model.origin[axis] * baked.scale[axis]! + baked.translation[axis]! * (axis === 0 ? -16 : 16);
    model.size[axis] *= baked.scale[axis]!;
  }
  warnings.push(...placementWarnings(value, baked !== undefined));
  return {model, warnings};
}
