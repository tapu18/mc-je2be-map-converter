import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { bedrockTemplate, buildMcstructure, readNbt, rememberedFacing, facings, templateStructure, type ItemMapping, type ItemModels, type MappingLookup, type NbtTag, type PlaceTemplate, type RememberedBlocks, type StructureSpec, type TemplateContents, type TemplateFrameStructures } from "@je2be/core";
import type { GeneratedStructures } from "./java-world.ts";
import type { LoadBlockIssue } from "./load-blocks.ts";
import { bedrockContainerTables } from "./saved-blocks.ts";
import { frameBlock, TemplateContentReader, type ContentIssue } from "./template-contents.ts";

export const templatePath = /^data\/([a-z0-9_.-]+)\/(structures?)\/([a-z0-9_.\/-]+)\.nbt$/;
const maxTemplateBytes = 32 * 1024 * 1024;
const bedrockExtension = ".mcstructure";

type Point = [number, number, number];
/** What only a LOAD block restores. `losses` is what `place template` leaves out. */
type Contents = { contents: TemplateContents; issues: ContentIssue[]; losses: string[] };
type Template = { id: string; size: Point } & Contents | { reason: string };
/** A button or lever whose facing the structure cannot hold (#1341). */
type LostFacing = [id: string, x: number, y: number, z: number, facing: number];
/** The structures of a template without its frames and with their items turned for mirrored loads (#1196). */
type FrameSpecs = { withoutFrames: StructureSpec; mirrored?: StructureSpec };
export type GeneratedStructureIssue = { path: string; id: string; kind: "collision" | "partial" | "skipped"; reason: string };

function compound(tag: NbtTag | undefined) {
  if (tag?.type !== "compound") throw Error("compound が必要");
  return tag.value;
}

function list(tag: NbtTag | undefined) {
  if (tag?.type !== "list") throw Error("list が必要");
  return tag.value;
}

function point(tag: NbtTag | undefined): Point {
  const [x, y, z, extra] = list(tag);
  if (x?.type !== "int" || y?.type !== "int" || z?.type !== "int" || extra) throw Error("整数の座標 3 個が必要");
  return [x.value, y.value, z.value];
}

function countEntity(counts: Map<string, number>, payload: NbtTag | undefined): void {
  const id = payload?.type === "compound" ? payload.value.get("id") : undefined;
  const kind = id?.type === "string" ? id.value : "ID 不明";
  counts.set(kind, (counts.get(kind) ?? 0) + 1);
}

function entityCounts(counts: Map<string, number>): string {
  return [...counts].map(([id, count]) => `${id} ${count} 件`).join("、");
}

function structureSpec(bytes: Buffer, mappings: MappingLookup, items: readonly ItemMapping[], issues: Set<string>, itemModels?: ItemModels): {spec: StructureSpec; frames?: FrameSpecs; lost: LostFacing[]} & Contents {
  const raw = gunzipSync(bytes, {maxOutputLength: maxTemplateBytes});
  const decoded = readNbt(raw, "java");
  if (decoded.length !== raw.length) throw Error("構造物の NBT に余分なデータがある");
  const root = compound(decoded.tag);
  const size = point(root.get("size"));
  if (size.some((value, axis) => value < 1 || value > (axis === 1 ? 384 : 64))) {
    throw Error(`構造物のサイズ ${size.join("×")} は BE の配置範囲外`);
  }
  const palettes = root.get("palettes");
  if (palettes && list(palettes).length !== 1) throw Error("複数のブロックパレットは未対応");
  const palette = list(palettes ? list(palettes)[0] : root.get("palette"));
  const entitiesTag = root.get("entities");
  const entities = entitiesTag ? list(entitiesTag) : [];
  const losses: string[] = [];
  const version = root.get("DataVersion");
  const reader = new TemplateContentReader(mappings, items, version?.type === "int" ? version.value : undefined, itemModels);
  for (const entity of entities) reader.entity(entity);
  const blockEntities = new Map<string, number>();
  const mapped = new Map<number, {java: {name: string; states: Record<string, string>}; target?: Omit<StructureSpec["blocks"][number], "pos">}>();
  const occupied = new Map<string, string>();
  let blocks: StructureSpec["blocks"] = [];
  const lost: LostFacing[] = [];
  for (const raw of list(root.get("blocks"))) {
    const block = compound(raw);
    const pos = point(block.get("pos"));
    if (pos.some((value, axis) => value < 0 || value >= size[axis]!)) throw Error(`構造物の範囲外の座標 ${pos.join(" ")}`);
    const key = pos.join(" ");
    if (occupied.has(key)) throw Error(`構造物内の座標が重複 ${key}`);
    const state = block.get("state");
    if (state?.type !== "int" || !palette[state.value]) throw Error("構造物のパレット番号が不正");
    const payload = block.get("nbt");
    if (!mapped.has(state.value)) {
      const entry = compound(palette[state.value]);
      const name = entry.get("id") ?? entry.get("Name");
      if (name?.type !== "string") throw Error("構造物のブロック ID が不正");
      const props = entry.get("properties") ?? entry.get("Properties");
      const states = Object.fromEntries(Array.from(props ? compound(props) : [], ([key, value]) => {
        if (value.type !== "string") throw Error(`構造物のブロック状態が不正: ${name.value}.${key}`);
        return [key, value.value];
      }));
      const match = mappings.block(name.value, states);
      if (states.waterlogged === "true") issues.add(`構造物内の水没状態は未対応: ${name.value}`);
      if (match.status !== "mapped") {
        issues.add(`BE に対応する構造物内ブロック状態がない: ${name.value} ${JSON.stringify(states)}`);
        mapped.set(state.value, {java: {name: name.value, states}});
      } else mapped.set(state.value, {java: {name: name.value, states}, target: {name: match.target.id, states: match.target.states}});
    }
    const {java, target} = mapped.get(state.value)!;
    occupied.set(key, java.name);
    const blockEntity = target && reader.block({pos, ...java, nbt: payload?.type === "compound" ? payload : undefined});
    if (payload && !blockEntity) countEntity(blockEntities, payload);
    const facing = target && rememberedFacing(java.name, java.states);
    if (facing) lost.push([java.name, ...pos, facings.indexOf(facing)]);
    if (target) blocks.push({pos, ...target, ...(blockEntity && {blockEntity})});
  }
  if (blockEntities.size) {
    losses.push(`ブロックエンティティの NBT は未対応: ${entityCounts(blockEntities)}`);
  }
  const frames = reader.frameBlocks(size, occupied), framed = new Set(frames.map(({pos}) => pos.join(" ")));
  // `place template` places the frames with the blocks, and the other entities not at all.
  const counts = new Map<string, number>();
  for (const entity of entities) countEntity(counts, entity.type === "compound" ? entity.value.get("nbt") : undefined);
  for (const {glow} of frames) {
    const kind = glow ? "minecraft:glow_item_frame" : "minecraft:item_frame", left = counts.get(kind)! - 1;
    if (left) counts.set(kind, left); else counts.delete(kind);
  }
  const unplaced = [...counts.values()].reduce((sum, count) => sum + count, 0);
  if (unplaced) losses.unshift(`構造物内エンティティ ${unplaced} 件は未対応: ${entityCounts(counts)}`);
  if (!frames.length) return {spec: {size, blocks, fillAir: false}, lost, losses, ...reader.result()};
  const withoutFrames: StructureSpec = {size, blocks, fillAir: false};
  blocks = blocks.filter(({pos}) => !framed.has(pos.join(" ")));
  const turned = frames.some(({item, rotation}) => item && rotation % 4);
  return {
    spec: {size, blocks: [...blocks, ...frames.map(frame => frameBlock(frame, false))], fillAir: false}, lost, losses, ...reader.result(),
    frames: {withoutFrames, ...(turned && {mirrored: {size, blocks: [...blocks, ...frames.map(frame => frameBlock(frame, true))], fillAir: false}})},
  };
}

/** Data pack lookup is world-wide. Later enabled packs replace earlier files with the same ID. */
export class TemplateStructures {
  readonly assets = new Map<string, Uint8Array>();
  private readonly issues: GeneratedStructureIssue[] = [];
  private readonly generated = new Map<string, {path: string; template: Template}>();
  private readonly generatedDirectories = new Map<string, string>();
  private readonly files = new Map<string, {bytes: Buffer; path: string}>();
  private readonly converted = new Map<string, Template>();
  private readonly lost = new Map<string, {size: Point; blocks: LostFacing[]}>();
  private readonly mappings: MappingLookup;
  private readonly items: readonly ItemMapping[];
  private readonly itemModels: ItemModels | undefined;
  /** Templates that a converted `place template` names. */
  private readonly placed = new Set<string>();
  /** LOAD blocks restore the contents of the templates, so only `place template` leaves anything out. */
  private restored = false;

  constructor(mappings: MappingLookup, items: readonly ItemMapping[] = [], itemModels?: ItemModels) {
    this.mappings = mappings;
    this.itemModels = itemModels;
    this.items = items;
  }

  get generatedIssues(): GeneratedStructureIssue[] {
    const partial = [...this.generated].flatMap(([id, {path, template}]) => "reason" in template || this.restored && !this.placed.has(id) ? []
      : template.losses.map(reason => ({path, id, kind: "partial" as const, reason})));
    return [...this.issues, ...partial];
  }

  register(id: string, bytes: Buffer, path: string): void {
    this.files.set(id, {bytes, path});
  }

  readonly reservesAssetId = (id: string): boolean => this.generated.has(id) || this.generatedDirectories.has(id + bedrockExtension);

  /** Call with the inventory of a world that passed assertPlainWorldTree. */
  addGenerated(world: string, directories: GeneratedStructures[]): void {
    // Inventory order puts structure/ before structures/ for the same namespace.
    for (const {namespace, directory, files} of directories) for (const file of files) {
      const resource = file.slice(0, -".nbt".length);
      const id = `${namespace}:${resource}`;
      const path = `${directory}/${file}`;
      const parts = [namespace, ...resource.split("/")];
      if (parts.some(part => !part || /[^a-z0-9_.-]/.test(part) || part === "." || part === "..")) {
        this.issues.push({path, id, kind: "skipped", reason: "構造物の名前空間・パスが不正"});
        continue;
      }
      const kept = this.generated.get(id);
      if (kept) {
        this.issues.push({path, id, kind: "collision", reason: `同じ ID の ${kept.path} を優先`});
        continue;
      }
      // A Java resource path can contain a directory ending in .mcstructure.
      // BDS would need that output path to be both a directory and a file.
      const parents = resource.split("/").slice(0, -1).map((_, index, folders) => `${namespace}:${folders.slice(0, index + 1).join("/")}`);
      const parentAsset = parents.find(parent => parent.endsWith(bedrockExtension) && this.assets.has(parent.slice(0, -bedrockExtension.length)));
      const conflict = this.generatedDirectories.get(id + bedrockExtension)
        ?? (parentAsset && this.generated.get(parentAsset.slice(0, -bedrockExtension.length))?.path);
      if (conflict) {
        const reason = `BE の出力先が重複するため ${conflict} を優先`;
        this.issues.push({path, id, kind: "collision", reason});
        this.generated.set(id, {path, template: {reason}});
        continue;
      }
      const issues = new Set<string>();
      let template: Template;
      try {
        const filename = join(world, path);
        if (statSync(filename).size > maxTemplateBytes) throw Error("構造物ファイルが 32 MiB の上限を超えている");
        const {spec, frames, lost, ...rest} = structureSpec(readFileSync(filename), this.mappings, this.items, issues, this.itemModels);
        if (!spec.blocks.length) throw Error("配置するブロックがない");
        this.assets.set(id, buildMcstructure(spec));
        if (lost.length) this.lost.set(id, {size: spec.size, blocks: lost});
        for (const parent of parents) if (!this.generatedDirectories.has(parent)) this.generatedDirectories.set(parent, path);
        template = {id, size: spec.size, ...this.withFrames(rest, frames, lost)};
      } catch (error) {
        issues.add(error instanceof Error ? error.message : String(error));
        template = {reason: `構造物 ${id}: ${[...issues].join(" / ")}`};
      }
      for (const reason of issues) this.issues.push({path, id, kind: "reason" in template ? "skipped" : "partial", reason});
      this.generated.set(id, {path, template});
    }
  }

  reportPackCollisions(): void {
    for (const [id, {path}] of this.generated) {
      const pack = this.files.get(id);
      if (pack) this.issues.push({path, id, kind: "collision", reason: `同じ ID のデータパック構造物 ${pack.path} よりワールドの構造物を優先`});
    }
  }

  private convert(id: string): Template {
    const generated = this.generated.get(id);
    if (generated) return generated.template;
    const file = this.files.get(id);
    if (!file) return {reason: `データパックに構造物ファイルがない: ${id}`};
    try {
      const issues = new Set<string>();
      const {spec, frames, lost, ...rest} = structureSpec(file.bytes, this.mappings, this.items, issues, this.itemModels);
      if (issues.size) throw Error([...rest.losses, ...issues].join("、"));
      if (!spec.blocks.length) throw Error("配置するブロックがない");
      return {id: this.addAsset(spec, lost), size: spec.size, ...this.withFrames(rest, frames, lost)};
    } catch (error) {
      return {reason: `構造物 ${id}: ${error instanceof Error ? error.message : String(error)}`};
    }
  }

  /** Adds a structure under an ID from its contents. */
  private addAsset(spec: StructureSpec, lost: LostFacing[]): string {
    const output = buildMcstructure(spec), hash = createHash("sha256").update(output);
    // Templates that differ only in what Bedrock loses are different structures for the runtime.
    let assetId = "je2be:template_" + (lost.length ? hash.update(JSON.stringify(lost)) : hash).digest("hex");
    while (this.reservesAssetId(assetId)) assetId += "_";
    this.assets.set(assetId, output);
    if (lost.length) this.lost.set(assetId, {size: spec.size, blocks: lost});
    return assetId;
  }

  private withFrames(contents: Contents, frames: FrameSpecs | undefined, lost: LostFacing[]): Contents {
    if (!frames) return contents;
    const structures: TemplateFrameStructures = {withoutFrames: this.addAsset(frames.withoutFrames, lost), ...(frames.mirrored && {mirrored: this.addAsset(frames.mirrored, lost)})};
    return {...contents, contents: {...contents.contents, frames: structures}};
  }

  /** The facings of these blocks in the structures of the output (#1341). */
  facings(ids: ReadonlySet<string>): NonNullable<RememberedBlocks["structures"]> {
    return [...this.lost].flatMap(([id, {size, blocks}]) => {
      const kept = blocks.filter(([block]) => ids.has(block)).flatMap(([, ...block]) => block);
      return kept.length && this.assets.has(id) ? [[id, size, kept] as [string, Point, number[]]] : [];
    });
  }

  private template(id: string): Template {
    let template = this.converted.get(id);
    if (!template) this.converted.set(id, template = this.convert(id));
    return template;
  }

  /** Every template that a LOAD block can name, because commands choose the name at run time (#1048). */
  named(): {templates: [string, string][]; failed: {id: string; path: string; reason: string}[]} {
    const templates: [string, string][] = [], failed: {id: string; path: string; reason: string}[] = [];
    for (const id of new Set([...this.generated.keys(), ...this.files.keys()])) {
      const template = this.template(id);
      if (!("reason" in template)) templates.push([id, template.id]);
      // generatedIssues already reports a file of the world that cannot be converted.
      else if (!this.generated.has(id)) failed.push({id, path: this.files.get(id)!.path, reason: template.reason});
    }
    return {templates, failed};
  }

  /** The entities that any template can place. Reading them does not add a structure to the output. */
  entities(): TemplateContents["entities"] {
    const kept = new Set(this.assets.keys());
    const entities = [...new Set([...this.generated.keys(), ...this.files.keys()])].flatMap(id => {
      const template = this.converted.get(id) ?? this.convert(id);
      return "reason" in template ? [] : template.contents.entities;
    });
    for (const id of this.assets.keys()) if (!kept.has(id)) this.assets.delete(id);
    return entities;
  }

  /**
   * What a LOAD block restores after it placed a template (#1067). `restores` is false without a LOAD block, and
   * `withEntities` is false when every one ignores entities. Call after the commands are rewritten.
   */
  contents({restores, withEntities, tables}: {restores: boolean; withEntities: boolean; tables: ReadonlySet<string>}): {contents: [string, TemplateContents][]; issues: LoadBlockIssue[]} {
    const found: [string, TemplateContents][] = [], issues: LoadBlockIssue[] = [];
    this.restored = restores;
    if (restores) for (const id of new Set([...this.generated.keys(), ...this.files.keys()])) {
      const template = this.template(id);
      if ("reason" in template) continue;
      const where = this.generated.get(id)?.path ?? this.files.get(id)!.path;
      const entities = withEntities ? template.contents.entities : [], {containers} = template.contents;
      const paintings = withEntities ? template.contents.paintings ?? [] : [], {frames} = template.contents;
      if (entities.length || containers.length || paintings.length || frames) found.push([id, {entities, containers, ...(paintings.length && {paintings}), ...(frames && {frames})}]);
      for (const {kind, entity, reason} of template.issues) if (withEntities || !entity) issues.push({kind, where, subject: id, reason});
      for (const table of new Set(containers.flatMap(({table}) => table ?? []))) if (!tables.has(table) && !bedrockContainerTables.has(table)) {
        issues.push({kind: "lost", where, subject: id, reason: `容器のルートテーブル ${table} が変換後のワールドにない`});
      }
    }
    return {contents: found, issues};
  }

  readonly rewrite = ({id, position, rotation, mirror}: PlaceTemplate): {command: string} | {reason: string} => {
    const template = this.template(id);
    if ("reason" in template) return template;
    if (this.generated.has(id)) this.placed.add(id);
    else if (template.losses.length) return {reason: `構造物 ${id}: ${template.losses.join("、")}`};

    const {dx, dz, ...placed} = bedrockTemplate(template.size, rotation, mirror);
    const offset = (a: number) => a < 0 ? `~${a}` : "~";
    // Java's place template keeps the item rotation of frames, which Bedrock turns when it mirrors (#1196).
    const structure = templateStructure(template.id, template.contents.frames, false, mirror);
    const idArg = structure.includes("/") ? `"${structure}"` : structure;
    return {command: `execute positioned ${position} run structure load ${idArg} ${offset(dx)} ~ ${offset(dz)} ${placed.rotation} ${placed.mirror}`};
  };
}
