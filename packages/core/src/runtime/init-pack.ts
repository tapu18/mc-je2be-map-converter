// 初期化パックの scripts/data.js の形（#634）。converter が書き、runtime-host が読む。
// 両方がこの型を参照し、片方だけの変更を型検査で検出する。
import type { RecipeTable } from "../features/recipe/rewrite.ts";
import type { SavedFrame } from "../features/entity/frame.ts";
import type { ItemModels } from "../features/entity/item-model.ts";
import type { EntityInitialState } from "../features/entity/initial-state.ts";
import type { RuntimeBlockTable } from "../command/runtime-native.ts";
import type { ContainerLockTable } from "../features/block_nbt/lock.ts";
import type { LoadBlockTable } from "../features/block_nbt/load-block.ts";
import type { RememberedBlocks } from "../features/block/remembered.ts";
import type { MovingBlockTable } from "../features/block_nbt/moving-piston-keys.ts";
import type { TemplateContents } from "../features/block_nbt/template-contents.ts";
import type { SignClickTable } from "../features/text/sign-click-table.ts";
import type { BlockReadTable } from "../mappings/block-reads.ts";
import type { MinedBlockTable } from "./mined-blocks.ts";
import type { RuntimeChain } from "./command-chain.ts";

/** BE の初回読み込み時に再配置する Java のエンティティ */
export interface PlacedEntity {
  type: string;
  dimension: string;
  pos: { x: number; y: number; z: number };
  rot: { x: number; y: number };
  uuid?: string;
  markerNbt?: string;
  interactionNbt?: string;
  /** 表示エンティティの仮想 NBT（`prepareDisplay` で正規化し `serializeStorage` した値） */
  displayNbt?: string;
  /** The Java UUID of the display this mob rides (#1426). It comes right before the mob. */
  vehicle?: string;
  /** `OnGround:1b` of a marker, an interaction or a display (#1481). Other entities take it from Bedrock. */
  onGround?: true;
  /** The frame whose block Chunker placed (#1416). */
  savedFrame?: SavedFrame;
  initialState?: EntityInitialState;
  name?: string;
  nameNbt?: string;
  tags: string[];
  persistent: boolean;
  invisible?: boolean;
  professionEvent?: string;
  equipment: { slot: string; type: string; count: number; damage?: number }[];
  scores: [string, number][];
}

/** 復元時に一度に読み込む矩形の一辺の上限（チャンク）。converter の整列と runtime-host の切り分けが同じ値を使う（#853） */
export const RESTORE_AREA_SIDE = 8;

/**
 * 復元順にエンティティを並べた写し。次元、RESTORE_AREA_SIDE 四方の区画、チャンクの順にし、
 * 入力順のまま矩形へ切る runtime-host の矩形数を、エンティティがいる区画の数以下にする（#853）。
 */
export function inRestoreOrder(entities: readonly PlacedEntity[]): PlacedEntity[] {
  const chunk = (n: number) => Math.floor(n / 16);
  const tile = (n: number) => Math.floor(chunk(n) / RESTORE_AREA_SIDE);
  return [...entities].sort((a, b) => a.dimension.localeCompare(b.dimension)
    || tile(a.pos.x) - tile(b.pos.x) || tile(a.pos.z) - tile(b.pos.z)
    || chunk(a.pos.x) - chunk(b.pos.x) || chunk(a.pos.z) - chunk(b.pos.z));
}

/** 目的変数の表示名・表示枠・保持者の表示名 */
export type ScoreDisplayData = { displayName?: string; slots: string[]; playerNames: [string, string][] };

/**
 * data.js の目的変数1件。既存のパックと互換の位置依存タプルで、後ろの省略できる要素は書かない。
 * [ID, 保持者とスコア, 判定基準, trigger を有効にした保持者, 表示]。組み立ては `objectiveEntry` を使う。
 */
export type ObjectiveEntry = [id: string, scores: [string, number][], criterion?: string | null, enabled?: string[] | null, display?: ScoreDisplayData];
export type ObjectiveData = ObjectiveEntry[];

/** 目的変数1件の入力。`ObjectiveScores`（Java の scoreboard.dat の読み取り結果）と同じ形 */
export interface ObjectiveSource {
  objective: string;
  criterion?: string;
  enabled?: string[];
  display?: ScoreDisplayData;
  scores: readonly { participant: string; score: number }[];
}

/** 目的変数1件を data.js のタプルにする。表示があれば5要素、判定基準だけなら3〜4要素、どちらもなければ2要素。 */
export function objectiveEntry(o: ObjectiveSource): ObjectiveEntry {
  const scores = o.scores.map((s): [string, number] => [s.participant, s.score]);
  if (o.display) return [o.objective, scores, o.criterion ?? null, o.enabled ?? null, o.display];
  if (!o.criterion) return [o.objective, scores];
  return o.criterion === "trigger" ? [o.objective, scores, o.criterion, o.enabled ?? []] : [o.objective, scores, o.criterion];
}

/** 保存済み forceload の読み込み矩形（両端を含むチャンク座標、次元は BE の ID）。 */
export interface SavedForceloadArea {
  dimension: string;
  min: {x: number; z: number};
  max: {x: number; z: number};
}

/** scripts/data.js が書き出す値。省略できるものは古いパックや手書きのテスト用パックにない */
export interface InitPackData {
  objectives: ObjectiveData;
  entities: PlacedEntity[];
  nativeCommands?: [string, string][];
  chains?: Record<string, RuntimeChain>;
  itemIds?: [string, string][];
  lecternIds?: [string, string][];
  signClicks?: SignClickTable;
  containerLocks?: ContainerLockTable;
  /** Data pack loot table per container that Java had not opened yet, by `containerLockKey` (#1132). */
  savedLoot?: [string, string][];
  loadBlocks?: LoadBlockTable;
  /** Structure ID in the pack for each Java template ID that a LOAD block can name (#1048). */
  structureTemplates?: [string, string][];
  /** Entities and containers per Java template ID, for the templates that have any (#1067). */
  templateContents?: [string, TemplateContents][];
  /** Reverse block table: the compact form from the converter (#1069), or the object form of hand-written packs. */
  blockStates?: BlockReadTable;
  macroBlocks?: RuntimeBlockTable;
  /** Facings of buttons and levers that Bedrock loses, when conditions of this world test them (#1341). */
  rememberedBlocks?: RememberedBlocks;
  /** Blocks that conditions compare with what a piston moves (#1420). */
  movingBlocks?: MovingBlockTable;
  /** The blocks that the `minecraft.mined` criteria of this world count (#1425). */
  minedBlocks?: MinedBlockTable;
  /** Whether conditions of this world compare the block of falling blocks, which the pack then follows (#1423). */
  fallingBlocks?: true;
  /** Recipe IDs the data packs define, and whether this pack has them (#1043). */
  recipes?: RecipeTable;
  savedForceload?: SavedForceloadArea[];
  /** The saved `max_block_modifications`, unless it is Java's default (#1016). */
  maxBlockModifications?: number;
  /** モデルの種類と内容から、リソースパック内の選択番号を引く。 */
  displayModels?: [string, number][];
  /** Models of the world's Java resource pack for the items that displays show (#1639). */
  itemModels?: ItemModels;
}

const initPackKeys = ["objectives", "entities", "nativeCommands", "chains", "itemIds", "lecternIds", "signClicks", "containerLocks", "savedLoot", "loadBlocks", "structureTemplates", "templateContents", "blockStates", "macroBlocks", "rememberedBlocks", "movingBlocks", "fallingBlocks", "minedBlocks", "recipes", "savedForceload", "maxBlockModifications", "displayModels", "itemModels"] as const satisfies readonly (keyof InitPackData)[];

/** data.js の本文。キーの順は固定し、undefined のものは書かない（パックの UUID が内容から決まるため） */
export function initPackDataModule(data: InitPackData): string {
  return initPackKeys.filter(key => data[key] !== undefined).map(key => `export const ${key} = ${JSON.stringify(data[key])};\n`).join("");
}
