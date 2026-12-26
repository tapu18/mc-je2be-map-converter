import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  child, deserializeCommandIR, deserializeStorage, displayModel, displayModelProperty, displaySummonInput,
  irTextFormat, modelDisplayKinds, nbt, prepareDisplay,
  type CommandIR, type Datapacks, type DisplayModel, type ItemModelNode, type ItemModels, type ModelPlacement, type NbtCompound, type PackDisplayModel, type PlacedEntity, type RuntimeChain,
} from "@je2be/core";
import { MIN_ENGINE_VERSION } from "./bedrock-target.ts";
import type { PackGeometry, ResourcePackModels } from "./resource-pack.ts";
import { registerWorldPack, stableUuid } from "./world-packs.ts";

type Kind = typeof modelDisplayKinds[number];
export interface DisplayCommandWarning {
  area: "command_block" | "datapack";
  where: string;
  command: string;
  reason: string;
}

/**
 * Items and blocks that `data` commands write into displays. The transformation of the target is not known here, so its
 * model is generated untransformed, which the host falls back to (#890).
 */
function displayWrites(ir: CommandIR): [string, NbtCompound][] {
  const nodes = ir.command!.nodes, value = nodes.find(node => node.value?.kind === "nbt")?.value;
  if (nodes[1]?.name !== "entity" || value?.kind !== "nbt") return [];
  const path = nodes[0]?.name === "modify" && nodes[3]?.value?.kind === "nbtPath" ? nodes[3].value.path : [];
  const [first] = path;
  const written = (key: string) => first?.kind === "key" ? first.key === key && path.length === 1 ? value.value : undefined
    : value.value.type === "compound" ? value.value.value.get(key) : undefined;
  return ([["minecraft:item_display", "item"], ["minecraft:block_display", "block_state"]] as const).flatMap(([type, key]) => {
    const tag = written(key);
    return tag ? [[type, nbt.compound({[key]: tag})] as [string, NbtCompound]] : [];
  });
}

/**
 * Necessary words of the commands read below, as `serializeCommandIR` writes them: `summon`, and `data` writing an item
 * or block state. Decoding the other lines took seconds on the largest map (#936).
 */
const mayShowModel = (serialized: string): boolean => serialized.includes('"summon"')
  || serialized.includes('"data"') && (serialized.includes('"item"') || serialized.includes('"block_state"'));

/** Whether a line can change the item of a display that exists, model data included (#1639). */
const mayWriteItem = (serialized: string): boolean => serialized.includes('"item"') && (serialized.includes('"data"') || serialized.includes('"store"'));

/** Elements of the models generated only for values that commands may write. */
const MAX_WRITTEN_ELEMENTS = 100_000;

/** Every pack model that model data can select. */
function* packModels(node: ItemModelNode): Generator<string> {
  if (typeof node === "string") yield node;
  else if (node && "by" in node) {
    for (const [, next] of node.cases) yield* packModels(next);
    yield* packModels(node.fallback);
  }
}

/** Use the same normalized NBT and model definition as the host, including inside execute ... run. */
export function collectDisplayModels(entities: readonly Pick<PlacedEntity, "type" | "displayNbt">[], chains: Record<string, RuntimeChain>, datapacks?: Datapacks, resources?: ResourcePackModels) {
  const models = new Map<Kind, Map<string, DisplayModel | PackDisplayModel>>(modelDisplayKinds.map(kind => [kind, new Map()]));
  const shown = new Map<string, Map<string, ModelPlacement>>();
  let writesItem = false;
  const warnings: DisplayCommandWarning[] = [];
  function add(type: string, display: NbtCompound) {
    const catalog = models.get(type.split(":")[1] as Kind);
    if (!catalog) return;
    const projection = displayModel(type, display, resources?.items), model = projection.packed ?? projection.model;
    if (model) catalog.set(JSON.stringify(model), model);
    if (projection.item) {
      const {id, placement} = projection.item, places = shown.get(id) ?? new Map<string, ModelPlacement>();
      shown.set(id, places.set(JSON.stringify(placement), placement));
    }
    return projection;
  }

  for (const entity of entities) if (entity.displayNbt && entity.type !== "je2be:text_display") {
    add(entity.type, deserializeStorage(entity.displayNbt));
  }
  function visit(ir: CommandIR, area: DisplayCommandWarning["area"], where: string, macro = ir.macro): void {
    if (ir.command?.run) visit(ir.command.run, area, where, macro);
    const entry = displaySummonInput(ir);
    const warn = (reason: string) => warnings.push({area, where, command: ir.source, reason});
    if (ir.command?.name === "data") {
      for (const [type, initial] of displayWrites(ir)) {
        const projection = add(type, prepareDisplay(type, initial));
        if (!macro) for (const reason of projection?.warnings ?? []) warn(reason);
      }
      return;
    }
    if (ir.command?.name !== "summon") return;
    const kind = entry?.type.split(":")[1] as Kind | undefined;
    const hasModelKind = kind !== undefined && models.has(kind);
    const dynamic = (name: string) => macro?.arguments.some(slot =>
      ir.command!.nodes.some(node => node.start === slot.start && node.name === name));
    if (dynamic("entity") || hasModelKind && dynamic("nbt")) {
      warn("マクロで決まるモデルは変換時に収集できない。同じモデルを使う静的な召喚または保存個体がある場合に描画する");
      return;
    }
    if (!entry || !hasModelKind) return;
    let normalized;
    try {
      normalized = prepareDisplay(entry.type, entry.initial, irTextFormat(ir));
    } catch {
      return; // The summon capability reports rejected initial NBT.
    }
    const projection = add(entry.type, normalized);
    for (const reason of projection?.warnings ?? []) warn(reason);
    const rotation = child(entry.initial, "Rotation");
    if ((projection?.model ?? projection?.packed) && rotation?.type === "list" && Number(rotation.value[1]?.value ?? 0)) {
      warn("個体の pitch は保持するが描画には反映しない");
    }
  }

  for (const chain of Object.values(chains)) for (const block of chain.blocks) if (block.command) {
    writesItem ||= mayWriteItem(block.command);
    if (!mayShowModel(block.command)) continue;
    const decoded = deserializeCommandIR(block.command);
    if (decoded.ok) visit(decoded.document.ir, "command_block", `${chain.dimension} (${block.pos.join(", ")})`);
  }

  // Runtime uses the highest priority definition of each function.
  const functions = new Map<string, string[]>();
  for (const pack of datapacks?.packs ?? []) for (const [id, lines] of Object.entries(pack.functions)) functions.set(id, lines);
  for (const [id, lines] of functions) for (const line of lines) {
    writesItem ||= mayWriteItem(line);
    if (!mayShowModel(line)) continue;
    const decoded = deserializeCommandIR(line);
    if (decoded.ok) visit(decoded.document.ir, "datapack", `function ${id}`);
  }

  // A command can write other model data into a display that has its place already, so each model needs that place too.
  let limited = false;
  if (writesItem) {
    const items = models.get("item_display")!;
    let budget = MAX_WRITTEN_ELEMENTS;
    for (const [id, places] of shown) for (const pack of new Set(packModels(resources!.items[id]!))) {
      const contexts = new Set([...places.values()].map(({context}) => context));
      // The host falls back to the untransformed model, so that one comes first.
      for (const placement of [...[...contexts].map((context): ModelPlacement => ({context, offset: [0, 0, 0], scale: [1, 1, 1]})), ...places.values()]) {
        const model: PackDisplayModel = {pack, ...placement}, key = JSON.stringify(model);
        if (items.has(key)) continue;
        budget -= resources!.elementCount(pack);
        if (budget < 0) limited = true;
        else items.set(key, model);
      }
    }
  }
  const packed = [...models.get("item_display")!.values()].filter(model => "pack" in model);
  const resourceIssues = resources?.usedIssues(shown.keys(), new Set(packed.map(({pack}) => pack))) ?? [];
  if (limited) resourceIssues.push("コマンドで切り替わり得るモデルが多すぎるため、一部を作らない。切り替えた後に表示されないことがある");
  for (const pack of new Set(packed.filter(model => resources!.sheared(model)).map(({pack}) => pack))) resourceIssues.push(`モデル ${pack}: 回転と不均一な拡大の組み合わせは近似`);
  const itemModels: ItemModels | undefined = shown.size ? Object.fromEntries([...shown.keys()].sort().map(id => [id, resources!.items[id]!])) : undefined;

  const catalog = modelDisplayKinds.map(kind => ({
    kind, models: [...models.get(kind)!].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0),
  }));
  return {catalog, warnings, resourceIssues, ...(itemModels && {itemModels})};
}

const allFaces = ["north", "south", "east", "west", "up", "down"];

function geometry(identifier: string, model?: DisplayModel, end = false) {
  const bounds = model ? Math.max(16, ...model.origin.map((v, i) => Math.max(Math.abs(v), Math.abs(v + model.size[i]!)))) / 8 : 2;
  const description = {identifier, texture_width: 16, texture_height: 16, visible_bounds_width: bounds,
    visible_bounds_height: bounds, visible_bounds_offset: [0, 0, 0]};
  if (!model) return {description, bones: [{name: "root", pivot: [0, 0, 0]}]};
  const faces = end ? model.ends! : model.faces ?? allFaces;
  const uv = Object.fromEntries(faces.map(face => [face, {uv: [0, 0], uv_size: [16, 16]}]));
  return {description, bones: [{name: "root", pivot: [0, 0, 0], cubes: [{origin: model.origin, size: model.size, uv}]}]};
}

interface ModelPart { texture: string; geometry: { description: { identifier: string } }; formatVersion: string }

const packGeometry = (identifier: string, {texture, bounds, bone}: PackGeometry) => ({
  description: {identifier, texture_width: texture.width, texture_height: texture.height, visible_bounds_width: bounds, visible_bounds_height: bounds, visible_bounds_offset: [0, 0, 0]},
  bones: [bone],
});

/** Build only the geometry and client definitions used by this world, with built-in textures and those of its resource pack. */
export function writeDisplayPack(worldDir: string, catalog: ReturnType<typeof collectDisplayModels>["catalog"], resources?: ResourcePackModels) {
  const files = new Map<string, unknown>();
  const images = new Map<string, Buffer>();
  const modelIds: [string, number][] = [];
  const counts = new Map<Kind, number>();
  /** One geometry for each texture of a model. */
  function modelParts(identifier: string, model: DisplayModel | PackDisplayModel): ModelPart[] {
    const name = (index: number) => index ? `${identifier}_${index}` : identifier;
    if ("pack" in model) return resources!.bake(model).map((baked, index) => {
      if (baked.texture.file) images.set(`${baked.texture.path}.png`, baked.texture.file);
      return {texture: baked.texture.path, geometry: packGeometry(name(index), baked), formatVersion: baked.formatVersion};
    });
    const base = {texture: model.texture, geometry: geometry(identifier, model), formatVersion: "1.12.0"};
    return model.endTexture ? [base, {texture: model.endTexture, geometry: geometry(name(1), model, true), formatVersion: "1.12.0"}] : [base];
  }
  for (const {kind, models} of catalog) {
    if (!models.length) continue;
    counts.set(kind, models.length);
    const empty = `geometry.je2be.${kind}.empty`;
    // Only the format that turned faces need reads `uv_rotation`.
    const geometries = new Map<string, unknown[]>([["1.12.0", [geometry(empty)]]]);
    const clientGeometries: Record<string, string> = {empty};
    const textures: Record<string, string> = {};
    const parts = models.map(([key, model], index) => {
      modelIds.push([`${kind}:${key}`, index + 1]);
      return modelParts(`geometry.je2be.${kind}.model_${index + 1}`, model);
    });
    textures.empty = parts[0]![0]!.texture;
    const controllers: Record<string, unknown> = {};
    for (let part = 0; part < Math.max(...parts.map(({length}) => length)); part++) {
      const entries = ["empty", ...parts.map((model, index) => {
        const found = model[part];
        if (!found) return "empty";
        const name = part ? `model_${index + 1}_${part}` : `model_${index + 1}`;
        clientGeometries[name] = found.geometry.description.identifier;
        textures[name] = found.texture;
        const sameFormat = geometries.get(found.formatVersion);
        if (sameFormat) sameFormat.push(found.geometry);
        else geometries.set(found.formatVersion, [found.geometry]);
        return name;
      })];
      const selector = `[q.property('${displayModelProperty}')]`;
      controllers[`controller.render.je2be.${kind}_${part}`] = {
        arrays: {
          geometries: {"Array.models": entries.map(entry => `Geometry.${entry}`)},
          textures: {"Array.skins": entries.map(entry => `Texture.${entry}`)},
        },
        geometry: `Array.models${selector}`, textures: [`Array.skins${selector}`], materials: [{"*": "Material.default"}],
      };
    }
    for (const [format, found] of geometries) files.set(`models/entity/${kind}${format === "1.12.0" ? "" : "_turned"}.geo.json`, {format_version: format, "minecraft:geometry": found});
    files.set(`render_controllers/${kind}.json`, {format_version: "1.8.0", render_controllers: controllers});
    files.set(`entity/${kind}.entity.json`, {format_version: "1.10.0", "minecraft:client_entity": {
      description: {identifier: `je2be:${kind}`, materials: {default: "entity_alphatest"}, textures,
        geometry: clientGeometries, render_controllers: Object.keys(controllers)},
    }});
  }
  if (!files.size) return {modelIds, counts};

  // Textures are named by their content, so the definitions cover them.
  const uuid = stableUuid(`display:${JSON.stringify([...files])}`);
  const version = [0, 1, 0];
  const dir = join(worldDir, "resource_packs", "je2be_display");
  for (const [file, content] of files) {
    const path = join(dir, file);
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, JSON.stringify(content));
  }
  for (const [file, image] of images) {
    const path = join(dir, file);
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, image);
  }
  const manifestPath = join(dir, "manifest.json");
  const previous = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")).header.uuid as string : undefined;
  writeFileSync(manifestPath, JSON.stringify({
    format_version: 2,
    header: {name: "Silkport displays", description: "Generated item and block display models", uuid, version, min_engine_version: MIN_ENGINE_VERSION},
    modules: [{type: "resources", uuid: stableUuid(`resources:${uuid}`), version}],
  }));
  registerWorldPack(worldDir, "resource", {pack_id: uuid, version}, previous);
  return {modelIds, counts, dependency: {uuid, version}};
}
