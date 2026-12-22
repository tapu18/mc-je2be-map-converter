// Java版ワールドのディレクトリを読む（Node 専用）。region・スコア・storage・エンティティの場所の違い（26.x と以前）を吸収する。
import { existsSync, globSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { deflateSync, gunzipSync, inflateSync } from "node:zlib";
import { stripEmptyingPredicates } from "./item-restore.ts";
import {
  blockEntities,
  child,
  chunkEntities,
  nbt,
  rewriteRegion,
  readCommandStorage,
  readNbt,
  readScoreboard,
  readTeams,
  RegionFile,
  type NbtCompound,
  type NbtTag,
  type ObjectiveScores,
  type SavedTeam,
} from "@je2be/core";

/**
 * 1つの圧縮 NBT（.mca のチャンク、gzip の .dat）を展開してよい最大バイト数（#837）。小さな入力が数 GB に展開されるのを防ぐ。
 * 配布マップ 19 ワールドの最大は .dat が 450,609、チャンクが 335,843 バイトで、その約 150 倍の余裕を持たせた
 * （scripts/measure_world_limits.py、実測の記録は docs/findings の 837-入力サイズの上限.md）。
 */
export const NBT_MAX_BYTES = 64 * 1024 * 1024;

/** maxBytes はテストが小さな値で境界を確かめるためのもの */
export function decompress(kind: "gzip" | "zlib", data: Uint8Array, maxBytes = NBT_MAX_BYTES): Uint8Array {
  try {
    return new Uint8Array((kind === "gzip" ? gunzipSync : inflateSync)(data, { maxOutputLength: maxBytes }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_BUFFER_TOO_LARGE") throw error;
    throw new Error(`圧縮された NBT の展開後サイズが上限（${maxBytes} バイト）を超えています`, { cause: error });
  }
}

export function readGzipNbt(file: string, maxBytes = NBT_MAX_BYTES): NbtCompound {
  let raw: Uint8Array;
  try {
    if (statSync(file).size > maxBytes) throw new Error(`ファイルサイズが上限（${maxBytes} バイト）を超えています`);
    raw = decompress("gzip", readFileSync(file), maxBytes);
  } catch (error) {
    throw new Error(`${file} を展開できません: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  return readNbt(raw, "java").tag;
}

/** 読み書きするリージョンファイルの名前。macOS の ._r.0.0.mca などは対象にしない */
export const REGION_NAME = /^r\.(-?\d+)\.(-?\d+)\.mca$/;

const CHUNKER_HANGING_TYPES = new Set(["item_frame", "glow_item_frame", "painting"]);
export const BEDROCK_DIMENSIONS = new Map([
  ["minecraft:overworld", "overworld"], ["minecraft:the_nether", "nether"], ["minecraft:the_end", "the_end"],
]);
export interface CustomDimension { dimension: string; regionFiles: number; entityFiles: number }
/** ワールドに同梱されたリソースパック。file はワールドからの相対パス */
export interface WorldResourcePack { file: string; bytes: number }
/** ストラクチャーブロックなどが保存した構造物。directory はワールドからの相対パス、files はその中の .nbt */
export interface GeneratedStructures { namespace: string; directory: string; files: string[] }
/** ワールドボーダーの保存値。dimension がなければ全ディメンション共通。size は直径、source はワールドからの相対パス（level.dat はキーも付ける） */
export interface SavedWorldBorder { dimension?: string; source: string; size: number; centerX: number; centerZ: number; lerpTarget: number; lerpTime: number }
export interface ChunkPosition { x: number; z: number }

const CHUNK_TICKETS = ["data", "minecraft", "chunk_tickets.dat"];
const LEGACY_CHUNKS = ["data", "chunks.dat"];
const WORLD_BORDER = ["data", "minecraft", "world_border.dat"];
const LEGACY_WORLD_BORDER = ["data", "world_border.dat"];
/** Java の新規ワールドのワールドボーダーの直径 */
export const DEFAULT_WORLD_BORDER_SIZE = 59999968;

/** Chunker に渡すトップレベルの壁掛けエンティティ（#637）。 */
export function chunkerHangingEntity(entity: NbtCompound, dimension: string): boolean {
  const id = child(entity, "id");
  return BEDROCK_DIMENSIONS.has(dimension) && id?.type === "string" && CHUNKER_HANGING_TYPES.has(id.value.replace(/^minecraft:/, ""));
}

export class JavaWorld {
  readonly dir: string;
  private readonly regionCache = new Map<string, RegionFile | undefined>();

  constructor(dir: string) {
    if (!existsSync(join(dir, "level.dat"))) throw new Error(`${dir} にlevel.datがない（Java版ワールドではない）`);
    this.dir = dir;
  }

  /** level.dat の DataVersion */
  dataVersion(): number | undefined {
    const v = child(child(readGzipNbt(join(this.dir, "level.dat")), "Data"), "DataVersion");
    return v?.type === "int" ? v.value : undefined;
  }

  /** ワールドにあるディメンション（"minecraft:overworld" など） */
  dimensions(): string[] {
    const out = new Set<string>();
    const dims = join(this.dir, "dimensions");
    if (existsSync(dims)) {
      for (const ns of readdirSync(dims, { withFileTypes: true }).filter((d) => d.isDirectory())) {
        for (const name of readdirSync(join(dims, ns.name), { withFileTypes: true }).filter((d) => d.isDirectory())) {
          if (["region", "entities"].some((folder) => existsSync(join(dims, ns.name, name.name, folder)))) out.add(`${ns.name}:${name.name}`);
        }
      }
    }
    // 26.x より前の場所
    if (existsSync(join(this.dir, "region"))) out.add("minecraft:overworld");
    if (existsSync(join(this.dir, "DIM-1", "region"))) out.add("minecraft:the_nether");
    if (existsSync(join(this.dir, "DIM1", "region"))) out.add("minecraft:the_end");
    return [...out].sort();
  }

  /** BE にないディメンション（ID にスラッシュを含むものも拾う）と、地形・エンティティの領域ファイルの数（#656） */
  customDimensions(): CustomDimension[] {
    const root = join(this.dir, "dimensions");
    const found = new Map<string, CustomDimension>();
    if (existsSync(root)) for (const path of globSync("*/*/**/{region,entities}", {cwd: root}).sort()) {
      const parts = path.split(sep);
      const folder = parts.pop()!;
      const [ns, ...name] = parts;
      const dimension = `${ns}:${name.join("/")}`;
      if (!name.length || BEDROCK_DIMENSIONS.has(dimension) || !statSync(join(root, path)).isDirectory()) continue;
      const entry = found.get(dimension) ?? {dimension, regionFiles: 0, entityFiles: 0};
      entry[folder === "region" ? "regionFiles" : "entityFiles"] = readdirSync(join(root, path)).filter(file => REGION_NAME.test(file)).length;
      found.set(dimension, entry);
    }
    return [...found.values()];
  }

  /** 同梱リソースパック。26.x の配布ワールドには resourcepacks/ の中に置くものがある（#669） */
  resourcePacks(): WorldResourcePack[] {
    return ["resources.zip", "resourcepacks/resources.zip"].flatMap(file => {
      const stat = statSync(join(this.dir, file), {throwIfNoEntry: false});
      return stat?.isFile() ? [{file, bytes: stat.size}] : [];
    });
  }

  /** generated/<名前空間>/ の構造物。フォルダ名は structures と、26.x の配布ワールドにある structure の両方を見る（#669） */
  generatedStructures(): GeneratedStructures[] {
    const root = join(this.dir, "generated");
    const found = new Map<string, GeneratedStructures>();
    if (existsSync(root)) for (const path of globSync("*/{structures,structure}/**/*.nbt", {cwd: root}).sort()) {
      if (!statSync(join(root, path)).isFile()) continue;
      const [namespace, folder, ...name] = path.split(sep) as [string, string, ...string[]];
      const directory = `generated/${namespace}/${folder}`;
      const entry = found.get(directory) ?? {namespace, directory, files: []};
      entry.files.push(name.join("/"));
      found.set(directory, entry);
    }
    return [...found.values()];
  }

  /** ディメンションのディレクトリ（26.x は dimensions/<ns>/<名前>、それより前は ./、DIM-1、DIM1） */
  dimensionDir(dimension = "minecraft:overworld"): string {
    const [ns, name] = dimension.includes(":") ? (dimension.split(":", 2) as [string, string]) : ["minecraft", dimension];
    const modern = join(this.dir, "dimensions", ns, name);
    if (existsSync(modern)) return modern;
    const legacy: Record<string, string> = { "minecraft:overworld": this.dir, "minecraft:the_nether": join(this.dir, "DIM-1"), "minecraft:the_end": join(this.dir, "DIM1") };
    return legacy[`${ns}:${name}`] ?? modern;
  }

  private region(file: string): RegionFile | undefined {
    if (!this.regionCache.has(file)) this.regionCache.set(file, existsSync(file) ? new RegionFile(new Uint8Array(readFileSync(file)), decompress) : undefined);
    return this.regionCache.get(file);
  }

  /** チャンク座標のチャンク（なければ undefined） */
  chunk(dimension: string, cx: number, cz: number, folder: "region" | "entities" = "region"): NbtCompound | undefined {
    const rx = Math.floor(cx / 32);
    const rz = Math.floor(cz / 32);
    return this.region(join(this.dimensionDir(dimension), folder, `r.${rx}.${rz}.mca`))?.chunk(cx - rx * 32, cz - rz * 32);
  }

  /** ディメンションの全チャンクを順に返す（region ファイルを1つずつ読み、読み終えたら手放す） */
  *chunks(dimension: string, folder: "region" | "entities" = "region"): Generator<NbtCompound> {
    const dir = join(this.dimensionDir(dimension), folder);
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir).filter((n) => REGION_NAME.test(n)).sort()) {
      const region = new RegionFile(new Uint8Array(readFileSync(join(dir, name))), decompress);
      for (let lz = 0; lz < 32; lz++)
        for (let lx = 0; lx < 32; lx++) {
          const c = region.chunk(lx, lz);
          if (c) yield c;
        }
    }
  }

  /** Java 26.x の専用ファイルを優先し、旧版では level.dat 内の保存値を読む。 */
  gameRules(): { source: string; entries: ReadonlyMap<string, NbtTag> } | undefined {
    const file = "data/minecraft/game_rules.dat";
    const modern = join(this.dir, file);
    if (existsSync(modern)) {
      const rules = child(readGzipNbt(modern), "data");
      if (rules?.type !== "compound") throw new Error(`${file} にゲームルールの data がない`);
      return { source: file, entries: rules.value };
    }
    const data = child(readGzipNbt(join(this.dir, "level.dat")), "Data");
    for (const key of ["game_rules", "GameRules"]) {
      const rules = child(data, key);
      if (!rules) continue;
      const source = `level.dat Data.${key}`;
      if (rules.type !== "compound") throw new Error(`${source} が compound ではない`);
      return { source, entries: rules.value };
    }
    return undefined;
  }

  private scoreboardRoot(): NbtCompound | undefined {
    const modern = join(this.dir, "data", "minecraft", "scoreboard.dat");
    const legacy = join(this.dir, "data", "scoreboard.dat");
    const path = existsSync(modern) ? modern : legacy;
    return existsSync(path) ? readGzipNbt(path) : undefined;
  }

  scoreboard(): ObjectiveScores[] {
    const root = this.scoreboardRoot();
    return root ? readScoreboard(root) : [];
  }

  /** scoreboard.dat に保存されたチーム */
  teams(): SavedTeam[] {
    const root = this.scoreboardRoot();
    return root ? readTeams(root) : [];
  }

  /** ディメンションごとの保存ファイル。paths は優先する順で、領域ファイルのない次元と、パスにスラッシュを含む次元 ID も拾う。 */
  private dimensionFiles(paths: string[][]): { dimension: string; file: string }[] {
    const dimensions = new Set(BEDROCK_DIMENSIONS.keys());
    const root = join(this.dir, "dimensions");
    if (existsSync(root)) {
      for (const suffix of paths) {
        for (const file of globSync(`*/*/**/${suffix.join("/")}`, {cwd: root})) {
          const [ns, ...name] = file.split(sep).slice(0, -suffix.length);
          if (name.length) dimensions.add(`${ns}:${name.join("/")}`);
        }
      }
    }
    return [...dimensions].sort().flatMap(dimension => {
      const dir = this.dimensionDir(dimension);
      const file = paths.map(parts => join(dir, ...parts)).find(existsSync);
      return file ? [{ dimension, file }] : [];
    });
  }

  /**
   * 保存済みのワールドボーダー（#867）。26.x と 1.21.9 以降はディメンションごとの world_border.dat、
   * 1.21.8 以前は level.dat に全ディメンション共通の値がある。
   */
  worldBorders(): SavedWorldBorder[] {
    const read = (source: string, data: NbtTag | undefined, keys: [string, string, string, string, string]): SavedWorldBorder => {
      const number = (key: string, fallback: number): number => {
        const value = child(data, key)?.value;
        return typeof value === "number" || typeof value === "bigint" ? Number(value) : fallback;
      };
      const size = number(keys[0], DEFAULT_WORLD_BORDER_SIZE);
      return { source, size, centerX: number(keys[1], 0), centerZ: number(keys[2], 0), lerpTarget: number(keys[3], size), lerpTime: number(keys[4], 0) };
    };
    const files = this.dimensionFiles([WORLD_BORDER, LEGACY_WORLD_BORDER]);
    if (files.length) return files.map(({ dimension, file }) =>
      ({ dimension, ...read(relative(this.dir, file).split(sep).join("/"), child(readGzipNbt(file), "data"), ["size", "center_x", "center_z", "lerp_target", "lerp_time"]) }));
    const level = child(readGzipNbt(join(this.dir, "level.dat")), "Data");
    if (!child(level, "BorderSize")) return [];
    return [read("level.dat Data.BorderSize", level, ["BorderSize", "BorderCenterX", "BorderCenterZ", "BorderSizeLerpTarget", "BorderSizeLerpTime"])];
  }

  /** 保存済み forceload。 */
  forcedChunks(onError?: (dimension: string, file: string, error: unknown) => void): Map<string, ChunkPosition[]> {
    const result = new Map<string, ChunkPosition[]>();
    for (const { dimension, file } of this.dimensionFiles([CHUNK_TICKETS, LEGACY_CHUNKS])) {
      try {
        const chunks = readForcedChunks(readGzipNbt(file));
        if (chunks.length) result.set(dimension, chunks);
      } catch (error) {
        if (!onError) throw error;
        onError(dimension, file, error);
      }
    }
    return result;
  }

  /** command storage（`名前空間:パス` → 値）。26.x は data/<ns>/command_storage.dat、それより前は data/command_storage_<ns>.dat */
  storage(onError?: (file: string, error: unknown) => void): Map<string, NbtTag> {
    const out = new Map<string, NbtTag>();
    const dataDir = join(this.dir, "data");
    if (!existsSync(dataDir)) return out;
    for (const entry of readdirSync(dataDir, { withFileTypes: true })) {
      const modern = entry.isDirectory() ? join(dataDir, entry.name, "command_storage.dat") : undefined;
      const legacy = /^command_storage_(.+)\.dat$/.exec(entry.name);
      const [ns, file] = modern && existsSync(modern) ? [entry.name, modern] : legacy ? [legacy[1]!, join(dataDir, entry.name)] : [undefined, undefined];
      if (!ns || !file) continue;
      try {
        const root = readGzipNbt(file);
        if (child(child(root, "data"), "contents")?.type !== "compound") throw new Error("missing storage contents");
        for (const [k, v] of readCommandStorage(ns, root)) out.set(k, v);
      } catch (error) { if (!onError) throw error; onError(file, error); }
    }
    return out;
  }

  /** ディメンションの全エンティティ（1.17 以降の entities/。それより前のチャンク内の Entities も読む） */
  *entities(dimension = "minecraft:overworld", legacy = true): Generator<NbtCompound> {
    let hasEntityChunks = false;
    for (const c of this.chunks(dimension, "entities")) {
      hasEntityChunks = true;
      yield* chunkEntities(c);
    }
    if (legacy && !hasEntityChunks) for (const c of this.chunks(dimension, "region")) yield* chunkEntities(c);
  }

  /**
   * Chunker 用コピーのスポナーを、中のモブを残したまま止める（#898）。BE のスポナーは doMobSpawning = false でも湧く。
   * 試練のスポナーは対象にしない。
   */
  stopSpawnersInChunkerCopy(): void {
    for (const dimension of this.dimensions()) {
      const dir = join(this.dimensionDir(dimension), "region");
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir).filter((n) => REGION_NAME.test(n))) {
        const file = join(dir, name);
        const result = rewriteRegion(readFileSync(file), decompress, deflateSync, (chunk) => {
          let changed = false;
          for (const entity of blockEntities(chunk)) {
            const id = child(entity, "id");
            if (id?.type !== "string" || id.value !== "minecraft:mob_spawner") continue;
            entity.value.set("RequiredPlayerRange", nbt.short(0));
            changed = true;
          }
          return changed ? chunk : undefined;
        });
        if (result) {
          writeFileSync(file, result);
          this.regionCache.delete(file);
        }
      }
    }
  }

  /** Chunker 用コピーには委譲するエンティティだけを残し、初期化パックとの二重配置を防ぐ。 */
  removeEntitiesFromChunkerCopy(legacy: boolean): void {
    for (const dimension of this.dimensions()) {
      const dir = this.dimensionDir(dimension);
      for (const folder of legacy ? ["entities", "region"] : ["entities"]) {
        const regionDir = join(dir, folder);
        if (!existsSync(regionDir)) continue;
        for (const name of readdirSync(regionDir).filter((n) => REGION_NAME.test(n))) {
          const file = join(regionDir, name);
          const result = rewriteRegion(readFileSync(file), decompress, deflateSync, (chunk) => {
            const rootChanged = filterChunkEntities(chunk, dimension);
            const levelChanged = filterChunkEntities(child(chunk, "Level"), dimension);
            return rootChanged || levelChanged ? chunk : undefined;
          });
          if (result) {
            writeFileSync(file, result);
            this.regionCache.delete(file);
          }
        }
      }
    }
  }
}

function readForcedChunks(root: NbtCompound): ChunkPosition[] {
  const data = child(root, "data");
  if (data?.type !== "compound") throw new Error("missing chunk ticket data");
  const tickets = child(data, "tickets");
  const forced = child(data, "Forced");
  const chunks = new Map<string, ChunkPosition>();
  const add = (x: number, z: number) => chunks.set(`${x},${z}`, {x, z});
  if (tickets !== undefined) {
    if (tickets.type !== "list") throw new Error("invalid chunk ticket list");
    for (const ticket of tickets.value) {
      const type = child(ticket, "type");
      if (type?.type !== "string" || type.value !== "minecraft:forced") continue;
      const pos = child(ticket, "chunk_pos");
      if (pos?.type !== "intArray" || pos.value.length !== 2) throw new Error("invalid forced chunk position");
      add(pos.value[0]!, pos.value[1]!);
    }
  } else if (forced !== undefined) {
    if (forced.type !== "longArray") throw new Error("invalid Forced array");
    for (const pos of forced.value) add(Number(BigInt.asIntN(32, pos)), Number(pos >> 32n));
  }
  return [...chunks.values()];
}

function filterChunkEntities(root: NbtTag | undefined, dimension: string): boolean {
  if (root?.type !== "compound") return false;
  const entities = child(root, "Entities");
  if (!entities) return false;
  if (entities.type !== "list") return root.value.delete("Entities");
  const kept = entities.value.filter(entity => entity.type === "compound").filter(entity => chunkerHangingEntity(entity, dimension));
  let changed = kept.length !== entities.value.length;
  // collectPlacedEntities は乗客を委譲せず、個別にスキップとして報告する。
  for (const entity of kept) changed = [entity.value.delete("Passengers"), stripEmptyingPredicates(entity)].includes(true) || changed;
  if (changed) root.value.set("Entities", { ...entities, value: kept });
  return changed;
}
