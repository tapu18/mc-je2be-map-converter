import { createHash } from "node:crypto";
import { vanillaTexture, type ItemModelNode, type ItemModels, type PackDisplayModel, type PackVersion, type Vector } from "@je2be/core";
import { layOverlays, readPackMetadata, type PackEntries } from "./datapack-metadata.ts";
import { checkPng } from "./png.ts";
import { readDatapackZip, type ZipLimits } from "./zip.ts";

/** Resource pack format by the DataVersion that introduced it, from `version.json` of each server (#1639). */
const RESOURCE_FORMATS: readonly [dataVersion: number, major: number, minor: number][] = [
  [3463, 15, 0], [3578, 18, 0], [3698, 22, 0], [3837, 32, 0], [3953, 34, 0], [4080, 42, 0], [4189, 46, 0], [4325, 55, 0],
  [4435, 63, 0], [4438, 64, 0], [4554, 69, 0], [4671, 75, 0], [4786, 84, 0], [4903, 88, 0], [5023, 97, 1],
];
/** Java 1.21.4 moved the choice of an item's model from `overrides` in its model to `items/`. */
const ITEM_DEFINITIONS = 46;

/** Render controllers per model, one for each texture. */
const MAX_TEXTURES = 8;
const MAX_ELEMENTS = 4096;
const MAX_DEPTH = 32;

type Json = Record<string, unknown>;
type Direction = "north" | "south" | "east" | "west" | "up" | "down";
const directions: readonly Direction[] = ["north", "south", "east", "west", "up", "down"];
const isObject = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const vectorOf = (value: unknown): Vector | undefined => Array.isArray(value) && value.length === 3 && value.every(finite) ? value as Vector : undefined;
const round = (n: number) => Math.round(n * 1e4) / 1e4 || 0;
const reasonOf = (error: unknown) => error instanceof Error ? error.message : String(error);

/** A resource ID with its namespace, or undefined for characters Java refuses. */
function resourceId(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const id = value.includes(":") ? value : `minecraft:${value}`;
  return /^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(id) ? id : undefined;
}
const assetPath = (folder: string, id: string, extension: string) => {
  const [namespace, path] = id.split(":") as [string, string];
  return `assets/${namespace}/${folder}/${path}${extension}`;
};

/** The vanilla parents that models of packs build on (`assets/minecraft/models` of Java 26.3). */
const cube = {parent: "block/block", elements: [{from: [0, 0, 0], to: [16, 16, 16], faces: Object.fromEntries(directions.map(face => [face, {texture: `#${face}`}]))}]};
const sides = (side: string, up: string, down: string) => ({parent: "block/cube", textures: {north: side, south: side, east: side, west: side, up, down}});
const VANILLA_PARENTS: Record<string, Json> = {
  "minecraft:block/block": {display: {
    gui: {rotation: [30, 225, 0], scale: [0.625, 0.625, 0.625]}, ground: {translation: [0, 3, 0], scale: [0.25, 0.25, 0.25]},
    fixed: {scale: [0.5, 0.5, 0.5]}, on_shelf: {rotation: [0, 180, 0]},
    thirdperson_righthand: {rotation: [75, 45, 0], translation: [0, 2.5, 0], scale: [0.375, 0.375, 0.375]},
    firstperson_righthand: {rotation: [0, 45, 0], scale: [0.4, 0.4, 0.4]}, firstperson_lefthand: {rotation: [0, 225, 0], scale: [0.4, 0.4, 0.4]},
  }},
  "minecraft:block/cube": cube,
  "minecraft:block/cube_all": sides("#all", "#all", "#all"),
  "minecraft:block/cube_column": sides("#side", "#end", "#end"),
  "minecraft:block/cube_bottom_top": sides("#side", "#top", "#bottom"),
  "minecraft:item/generated": {parent: "builtin/generated", display: {
    ground: {translation: [0, 2, 0], scale: [0.5, 0.5, 0.5]}, head: {rotation: [0, 180, 0], translation: [0, 13, 7]},
    thirdperson_righthand: {translation: [0, 3, 1], scale: [0.55, 0.55, 0.55]},
    firstperson_righthand: {rotation: [0, -90, 25], translation: [1.13, 3.2, 1.13], scale: [0.68, 0.68, 0.68]}, fixed: {rotation: [0, 180, 0]},
  }},
  "minecraft:item/handheld": {parent: "item/generated", display: {
    thirdperson_righthand: {rotation: [0, -90, 55], translation: [0, 4, 0.5], scale: [0.85, 0.85, 0.85]},
    thirdperson_lefthand: {rotation: [0, 90, -55], translation: [0, 4, 0.5], scale: [0.85, 0.85, 0.85]},
    firstperson_righthand: {rotation: [0, -90, 25], translation: [1.13, 3.2, 1.13], scale: [0.68, 0.68, 0.68]},
    firstperson_lefthand: {rotation: [0, 90, -25], translation: [1.13, 3.2, 1.13], scale: [0.68, 0.68, 0.68]},
  }},
};

/** A texture of the output. `file` is absent for one that Bedrock has. The size is in units of a sixteenth of the first frame. */
export interface PackTexture { path: string; file?: Buffer; width: number; height: number }
interface Face { uv: [number, number, number, number]; rotation: number }
interface Element { from: Vector; to: Vector; rotation?: { axis: 0 | 1 | 2; angle: number; origin: Vector }; faces: Partial<Record<Direction, Face>> }
interface Transform { rotation: Vector; translation: Vector; scale: Vector }
interface PackModel { parts: { texture: PackTexture; elements: Element[] }[]; display: Record<string, Transform>; issues: string[] }

/** One texture of a baked model: a Bedrock geometry without its identifier. */
export interface PackGeometry { texture: PackTexture; formatVersion: "1.12.0" | "1.21.0"; bounds: number; bone: Json }

/** Java's UV of a face that names none, from the position of the element. */
function defaultUv(face: Direction, [x1, y1, z1]: Vector, [x2, y2, z2]: Vector): Face["uv"] {
  switch (face) {
    case "down": return [x1, 16 - z2, x2, 16 - z1];
    case "up": return [x1, z1, x2, z2];
    case "north": return [16 - x2, 16 - y2, 16 - x1, 16 - y1];
    case "south": return [x1, 16 - y2, x2, 16 - y1];
    case "west": return [z1, 16 - y2, z2, 16 - y1];
    case "east": return [16 - z2, 16 - y2, 16 - z1, 16 - y1];
  }
}

/** Java turns a display transform around x, y and z of the model, and Bedrock a bone around z, y and x. In degrees. */
function bedrockRotation([x, y, z]: Vector): Vector {
  const [a, b, c] = [x, y, z].map(n => n * Math.PI / 180) as Vector;
  const [sa, ca, sb, cb, sc, cc] = [Math.sin(a), Math.cos(a), Math.sin(b), Math.cos(b), Math.sin(c), Math.cos(c)] as const;
  // Entries of Rx·Ry·Rz.
  const m00 = cb * cc, m01 = -cb * sc, m10 = sa * sb * cc + ca * sc, m11 = ca * cc - sa * sb * sc, m20 = sa * sc - ca * sb * cc, m21 = ca * sb * sc + sa * cc, m22 = ca * cb;
  const locked = Math.abs(m20) > 0.999999;
  const turns = locked ? [0, -Math.sign(m20) * Math.PI / 2, Math.atan2(-m01, m11)] : [Math.atan2(m21, m22), Math.asin(-m20), Math.atan2(m10, m00)];
  const [rx, ry, rz] = turns.map(n => n * 180 / Math.PI) as Vector;
  // The x axis of a geometry file points the other way.
  return [round(-rx), round(-ry), round(rz)];
}

function geometryFace(name: Direction, { uv: [u1, v1, u2, v2], rotation }: Face): Json {
  // A half turn needs no `uv_rotation`, which only the 1.21.0 format has. The upper and lower faces are stored turned.
  const swapped = (name === "up" || name === "down") !== (rotation === 180);
  const [a, b, c, d] = swapped ? [u2, v2, u1, v1] : [u1, v1, u2, v2];
  return {uv: [round(a), round(b)], uv_size: [round(c - a), round(d - b)], ...(rotation % 180 ? {uv_rotation: rotation} : {})};
}

/** The models that the resource pack bundled with a world gives items, as far as displays can show them. */
export class ResourcePackModels {
  readonly items: ItemModels;
  /** Problems of the pack as a whole. */
  readonly issues: string[] = [];
  private readonly files: PackEntries;
  private readonly definitions: boolean;
  private readonly itemIssues = new Map<string, Set<string>>();
  private readonly models = new Map<string, PackModel | { error: string } | null>();
  private readonly textures = new Map<string, PackTexture | { error: string }>();

  constructor(files: PackEntries, dataVersion: number | undefined) {
    this.files = new Map(files);
    const [, major, minor] = RESOURCE_FORMATS.findLast(([since]) => dataVersion === undefined || since <= dataVersion) ?? RESOURCE_FORMATS[0]!;
    const version: PackVersion = [major, minor];
    this.definitions = major >= ITEM_DEFINITIONS;
    const metadata = readPackMetadata(this.files);
    if (!isObject(metadata)) this.issues.push("pack.mcmeta を読み取れない。オーバーレイを使わずに読む");
    else if (metadata.overlays !== undefined) {
      const entries = isObject(metadata.overlays) ? metadata.overlays.entries : undefined;
      const invalid = () => { this.issues.push("pack.mcmeta のオーバーレイの定義が不正で、その中身を使わない"); };
      if (Array.isArray(entries)) layOverlays(this.files, entries, version, "assets", invalid);
      else invalid();
    }
    const items: Record<string, ItemModelNode> = {};
    for (const path of this.files.keys()) {
      const legacy = /^assets\/([^/]+)\/models\/item\/(.+)\.json$/.exec(path);
      const modern = this.definitions ? /^assets\/([^/]+)\/items\/(.+)\.json$/.exec(path) : null;
      const match = modern ?? legacy, id = match && resourceId(`${match[1]}:${match[2]}`);
      if (!id || !modern && Object.hasOwn(items, id)) continue;
      items[id] = modern ? this.definition(id, path) : this.itemModel(id, path);
    }
    this.items = items;
  }

  /** What the output leaves out or approximates of these items and models. */
  usedIssues(items: Iterable<string>, models: Iterable<string>): string[] {
    const found = new Set(this.issues);
    for (const id of items) for (const issue of this.itemIssues.get(id) ?? []) found.add(`アイテム ${id}: ${issue}`);
    for (const id of models) {
      const model = this.models.get(id);
      if (model && "issues" in model) for (const issue of model.issues) found.add(`モデル ${id}: ${issue}`);
    }
    return [...found].sort();
  }

  elementCount(id: string): number {
    const model = this.models.get(id);
    return model && "parts" in model ? model.parts.reduce((n, {elements}) => n + elements.length, 0) : 0;
  }

  /** Whether an uneven scale would shear the model, which a geometry cannot do. */
  sheared({ pack, context, scale }: PackDisplayModel): boolean {
    const model = this.models.get(pack);
    if (!model || "error" in model || scale.every(n => n === scale[0])) return false;
    return (model.display[context]?.rotation ?? []).some(n => n % 180) || model.parts.some(({elements}) => elements.some(({rotation}) => rotation));
  }

  /**
   * Bedrock geometries of a model at the place of a display, one for each texture. Java shows the model turned half around, and
   * a Bedrock entity faces the north of its geometry, so the axes of the model stay. Those of the display's own offset turn.
   */
  bake({ pack, context, offset, scale }: PackDisplayModel): PackGeometry[] {
    const model = this.models.get(pack);
    if (!model || "error" in model) return [];
    const display = model.display[context] ?? identity;
    const size = display.scale.map((n, i) => n * scale[i]!) as Vector;
    const center = [offset[0] * -16, offset[1] * 16, offset[2] * -16].map((n, i) => n + display.translation[i]! * scale[i]!) as Vector;
    const file = ([x, y, z]: Vector): Vector => [round(-x), round(y), round(z)];
    const place = (point: Vector) => point.map((n, i) => center[i]! + (n - 8) * size[i]!) as Vector;
    return model.parts.map(({ texture, elements }) => {
      let reach = 16, turned = false;
      const cubes = elements.map(({ from, to, rotation, faces }) => {
        const a = place(from), b = place(to);
        const low = a.map((n, i) => Math.min(n, b[i]!)) as Vector, high = a.map((n, i) => Math.max(n, b[i]!)) as Vector;
        const pivot = rotation && place(rotation.origin);
        reach = Math.max(reach, Math.hypot(...center) + Math.hypot(...low.map((n, i) => Math.max(Math.abs(n - center[i]!), Math.abs(high[i]! - center[i]!)))) * (rotation ? 2 : 1));
        turned ||= Object.values(faces).some(face => face.rotation % 180);
        return {
          origin: file([high[0], low[1], low[2]]), size: high.map((n, i) => round(n - low[i]!)),
          ...(rotation && pivot && {pivot: file(pivot), rotation: [0, 1, 2].map(axis => axis !== rotation.axis ? 0 : axis === 2 ? rotation.angle : -rotation.angle)}),
          uv: Object.fromEntries(directions.flatMap(name => faces[name] ? [[name, geometryFace(name, faces[name])]] : [])),
        };
      });
      const turn = bedrockRotation(display.rotation);
      const bone = {name: "root", pivot: file(center), ...(turn.some(n => n) && {rotation: turn}), cubes};
      return {texture, formatVersion: turned ? "1.21.0" : "1.12.0", bounds: round(reach / 8), bone};
    });
  }

  private json(path: string): Json {
    const text = this.files.get(path)!.toString("utf8").replace(/^\ufeff/, "");
    const value: unknown = JSON.parse(text);
    if (!isObject(value)) throw new Error("JSON オブジェクトではない");
    return value;
  }

  private itemIssue(id: string, issue: string): void {
    const known = this.itemIssues.get(id);
    if (known) known.add(issue);
    else this.itemIssues.set(id, new Set([issue]));
  }

  /** A model of the pack, or the vanilla one of the same name. */
  private leaf(value: unknown): ItemModelNode {
    const id = resourceId(value);
    if (!id) return {error: "モデルの ID が不正"};
    if (!this.files.has(assetPath("models", id, ".json"))) {
      const vanilla = /^minecraft:(?:item|block)\/([^/]+)$/.exec(id);
      return vanilla ? {vanilla: `minecraft:${vanilla[1]}`} : {error: `モデル ${id} が同梱パックにない`};
    }
    let model = this.models.get(id);
    if (model === undefined) {
      try { model = this.readModel(id); } catch (error) { model = {error: `モデル ${id}: ${reasonOf(error)}`}; }
      this.models.set(id, model);
    }
    return model === null ? null : "error" in model ? model : id;
  }

  /** Before 1.21.4: the last matching entry of `overrides`, or else the model itself. */
  private itemModel(id: string, path: string): ItemModelNode {
    const [namespace, name] = id.split(":") as [string, string];
    const own = this.leaf(`${namespace}:item/${name}`);
    if (this.definitions) return own;
    let overrides: unknown;
    try { overrides = this.json(path).overrides; } catch { return own; }
    if (!Array.isArray(overrides) || !overrides.length) return own;
    const cases: [number, ItemModelNode][] = [];
    for (const entry of overrides as unknown[]) {
      const predicate = isObject(entry) && isObject(entry.predicate) ? entry.predicate : undefined;
      if (!isObject(entry) || !predicate) { this.itemIssue(id, "overrides の項目を読み取れない"); continue; }
      const {custom_model_data: data = predicate["minecraft:custom_model_data"], "minecraft:custom_model_data": _, ...others} = predicate;
      if (Object.keys(others).length) { this.itemIssue(id, `overrides の条件 ${Object.keys(others).sort().join("、")} は判定せず、その項目を使わない`); continue; }
      if (data !== undefined && !finite(data)) { this.itemIssue(id, "overrides の項目を読み取れない"); continue; }
      cases.push([data ?? -Number.MAX_VALUE, this.leaf(entry.model)]);
    }
    return cases.length ? {by: "number", index: 0, scale: 1, cases, fallback: own} : own;
  }

  /** Since 1.21.4: `items/<id>.json`. */
  private definition(id: string, path: string): ItemModelNode {
    try { return this.node(id, this.json(path).model, 0); } catch (error) { return {error: `アイテム定義を読み取れない: ${reasonOf(error)}`}; }
  }

  private node(id: string, value: unknown, depth: number): ItemModelNode {
    if (!isObject(value) || depth > MAX_DEPTH) return {error: "アイテム定義の形が不正"};
    const type = resourceId(value.type)?.replace(/^minecraft:/, ""), property = resourceId(value.property)?.replace(/^minecraft:/, "");
    const next = (model: unknown): ItemModelNode => model === undefined ? {error: "条件に合うモデルがない"} : this.node(id, model, depth + 1);
    const index = value.index === undefined ? 0 : Number(value.index);
    const data = property === "custom_model_data" && Number.isSafeInteger(index) && index >= 0;
    const list = (entries: unknown): Json[] => Array.isArray(entries) ? entries.filter(isObject) : [];
    switch (type) {
      case "empty": return null;
      case "model":
        if (Array.isArray(value.tints) && value.tints.length) this.itemIssue(id, "tints の色は付けない");
        return this.leaf(value.model);
      case "composite": {
        const models = list(value.models).map(next).filter(node => node !== null);
        return models.length > 1 ? {error: "composite（複数のモデルの重ね合わせ）は未対応"} : models[0] ?? null;
      }
      case "range_dispatch": {
        if (!data) break;
        const cases = list(value.entries).flatMap((entry): [number, ItemModelNode][] => finite(entry.threshold) ? [[entry.threshold, next(entry.model)]] : []);
        return {by: "number", index, scale: finite(value.scale) ? value.scale : 1, cases: cases.sort(([a], [b]) => a - b), fallback: next(value.fallback)};
      }
      case "select": {
        const context = property === "display_context";
        if (!data && !context) break;
        const cases = list(value.cases).map((entry): [string[], ItemModelNode] => [[entry.when].flat().filter(when => typeof when === "string"), next(entry.model)]);
        return {by: context ? "context" : "string", index: context ? 0 : index, cases, fallback: next(value.fallback)};
      }
      case "condition":
        if (!data) break;
        return {by: "flag", index, cases: [[["true"], next(value.on_true)]], fallback: next(value.on_false)};
      default: return {error: `アイテム定義の種類 ${type ?? "（不明）"} は未対応`};
    }
    // The state of a display that no command changes, such as an item nobody uses.
    const fallback = type === "condition" ? value.on_false : value.fallback;
    this.itemIssue(id, `アイテム定義の条件 ${property ?? "（不明）"} は判定せず、条件に合わないときのモデルを使う`);
    return next(fallback);
  }

  /** Merge a model with its parents. Null shows nothing. */
  private readModel(id: string): PackModel | null {
    const chain: Json[] = [];
    let generated = false;
    for (let at: string | undefined = id; at;) {
      if (at === "minecraft:builtin/generated") { generated = true; break; }
      if (at === "minecraft:builtin/entity") throw new Error("コードで描くモデル（builtin/entity）は未対応");
      const path = assetPath("models", at, ".json");
      const model: Json | undefined = this.files.has(path) ? this.json(path) : VANILLA_PARENTS[at];
      if (!model) throw new Error(`親モデル ${at} が同梱パックにない`);
      chain.push(model);
      if (chain.length > MAX_DEPTH) throw new Error("親モデルが循環しているか深すぎる");
      if (model.parent === undefined) break;
      at = resourceId(model.parent);
      if (!at) throw new Error("親モデルの ID が不正");
    }
    const issues = new Set<string>();
    const textures: Json = Object.assign({}, ...chain.map(model => isObject(model.textures) ? model.textures : {}).reverse());
    const elements = generated ? this.layers(textures) : chain.find(model => Array.isArray(model.elements))?.elements as unknown[] | undefined ?? [];
    if (elements.length > MAX_ELEMENTS) throw new Error(`要素が多すぎる（${elements.length} 個、上限 ${MAX_ELEMENTS}）`);
    const parts = new Map<string, PackModel["parts"][number]>();
    let faces = 0;
    for (const source of elements) {
      const element = readElement(source, issues);
      if (!element) continue;
      const byPart = new Map<string, Element>();
      for (const [name, face, reference] of element.faces) {
        faces++;
        const texture = this.texture(textures, reference);
        if ("error" in texture) { issues.add(`${texture.error}。その面を描かない`); continue; }
        if (texture.height !== 16 || texture.width !== 16) issues.add("テクスチャのアニメーションは先頭のコマで止まる");
        const part = parts.get(texture.path) ?? {texture, elements: []};
        parts.set(texture.path, part);
        let shared = byPart.get(texture.path);
        if (!shared) {
          shared = {...element.shape, faces: {}};
          byPart.set(texture.path, shared);
          part.elements.push(shared);
        }
        shared.faces[name] = face;
      }
    }
    if (!faces) return null;
    if (!parts.size) throw new Error([...issues].join("、"));
    if (parts.size > MAX_TEXTURES) throw new Error(`テクスチャが多すぎる（${parts.size} 枚、上限 ${MAX_TEXTURES}）`);
    const display: PackModel["display"] = {};
    for (const model of chain.toReversed()) if (isObject(model.display)) for (const [context, value] of Object.entries(model.display)) {
      if (isObject(value)) display[context] = readTransform(value);
    }
    for (const hand of ["thirdperson", "firstperson"]) {
      const left = display[`${hand}_lefthand`] ?? display[`${hand}_righthand`];
      if (left) {
        const {rotation: [x, y, z], translation: [tx, ty, tz], scale} = left;
        display[`${hand}_lefthand`] = {rotation: [x, -y, -z], translation: [-tx, ty, tz], scale};
      }
    }
    return {parts: [...parts.values()], display, issues: [...issues]};
  }

  /** The sprites of `item/generated`. Java gives them the depth of a pixel, which is left out. */
  private layers(textures: Json): Json[] {
    const elements: Json[] = [];
    for (let layer = 0; textures[`layer${layer}`] !== undefined; layer++) {
      const texture = `#layer${layer}`, depth = layer / 100;
      elements.push({from: [0, 0, 8 - depth], to: [16, 16, 8 + depth], faces: {south: {uv: [0, 0, 16, 16], texture}, north: {uv: [16, 0, 0, 16], texture}}});
    }
    return elements;
  }

  private texture(textures: Json, reference: string): PackTexture | { error: string } {
    let value: unknown = reference.startsWith("#") ? reference : `#${reference}`;
    for (let depth = 0; typeof value === "string" && value.startsWith("#"); depth++) {
      if (depth > MAX_DEPTH) return {error: `テクスチャ ${reference} の参照が循環している`};
      const next: unknown = textures[value.slice(1)];
      value = isObject(next) ? next.sprite : next;
    }
    const id = resourceId(value);
    if (!id) return {error: `テクスチャ ${reference} の参照先がない`};
    let texture = this.textures.get(id);
    if (!texture) {
      texture = this.readTexture(id);
      this.textures.set(id, texture);
    }
    return texture;
  }

  private readTexture(id: string): PackTexture | { error: string } {
    const path = assetPath("textures", id, ".png"), file = this.files.get(path);
    if (!file) {
      const vanilla = id.startsWith("minecraft:") ? vanillaTexture(id.slice("minecraft:".length)) : undefined;
      return vanilla ? {path: vanilla, width: 16, height: 16} : {error: `テクスチャ ${id} が同梱パックにない`};
    }
    try {
      const { width, height } = checkPng(file);
      const output = {path: `textures/je2be/${createHash("sha256").update(file).digest("hex").slice(0, 16)}`, file};
      if (!this.files.has(`${path}.mcmeta`)) return {...output, width: 16, height: 16};
      const animation = this.json(`${path}.mcmeta`).animation;
      if (!isObject(animation)) return {...output, width: 16, height: 16};
      // A frame is a square as wide as the shorter side unless the file says otherwise.
      const side = Math.min(width, height), given = [animation.width, animation.height].map(n => finite(n) && n > 0 ? n : undefined);
      const frame = given[0] || given[1] ? [given[0] ?? width, given[1] ?? height] : [side, side];
      return {...output, width: round(16 * width / frame[0]!), height: round(16 * height / frame[1]!)};
    } catch (error) {
      return {error: `テクスチャ ${id} を使えない: ${reasonOf(error)}`};
    }
  }
}

const identity: Transform = {rotation: [0, 0, 0], translation: [0, 0, 0], scale: [1, 1, 1]};

/** Java limits the translation to 80 and the scale to 4. */
function readTransform(value: Json): Transform {
  const limited = (tag: unknown, fallback: Vector, limit: number) => (vectorOf(tag) ?? fallback).map(n => Math.max(-limit, Math.min(limit, n))) as Vector;
  return {rotation: vectorOf(value.rotation) ?? [0, 0, 0], translation: limited(value.translation, [0, 0, 0], 80), scale: limited(value.scale, [1, 1, 1], 4)};
}

function readElement(source: unknown, issues: Set<string>): { shape: Omit<Element, "faces">; faces: [Direction, Face, string][] } | undefined {
  const from = isObject(source) ? vectorOf(source.from) : undefined, to = isObject(source) ? vectorOf(source.to) : undefined;
  if (!isObject(source) || !from || !to || !isObject(source.faces)) { issues.add("要素の from・to・faces を読み取れず、その要素を描かない"); return; }
  const faces: [Direction, Face, string][] = [];
  for (const name of directions) {
    const face = source.faces[name];
    if (!isObject(face) || typeof face.texture !== "string") continue;
    const uv = Array.isArray(face.uv) && face.uv.length === 4 && face.uv.every(finite) ? face.uv as Face["uv"] : defaultUv(name, from, to);
    const rotation = finite(face.rotation) && face.rotation % 90 === 0 ? (face.rotation % 360 + 360) % 360 : 0;
    faces.push([name, {uv, rotation}, face.texture]);
  }
  const turn = source.rotation;
  if (turn === undefined) return {shape: {from, to}, faces};
  const axis = isObject(turn) && typeof turn.axis === "string" ? ["x", "y", "z"].indexOf(turn.axis) : -1;
  if (!isObject(turn) || axis < 0 || !finite(turn.angle)) { issues.add("要素の rotation が1軸の回転ではなく、回さずに描く"); return {shape: {from, to}, faces}; }
  if (!turn.angle) return {shape: {from, to}, faces};
  const origin = vectorOf(turn.origin) ?? [8, 8, 8];
  // `rescale` stretches the other two axes so that the turned element spans the same width.
  const stretch = turn.rescale === true ? 1 / Math.max(Math.abs(Math.cos(turn.angle * Math.PI / 180)), Math.abs(Math.sin(turn.angle * Math.PI / 180))) : 1;
  const stretched = (point: Vector) => point.map((n, i) => i === axis ? n : origin[i]! + (n - origin[i]!) * stretch) as Vector;
  return {shape: {from: stretched(from), to: stretched(to), rotation: {axis: axis as 0 | 1 | 2, angle: turn.angle, origin}}, faces};
}

/** Read the ZIP under the same limits as data packs. */
export const readResourcePack = (file: string, dataVersion: number | undefined, limits?: ZipLimits): ResourcePackModels =>
  new ResourcePackModels(readDatapackZip(file, limits), dataVersion);
