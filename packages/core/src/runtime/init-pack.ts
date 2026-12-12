// 初期化パックの scripts/data.js の形（#634）。converter が書き、runtime-host が読む。
// 両方がこの型を参照し、片方だけの変更を型検査で検出する。
import type { EntityInitialState } from "../features/entity/initial-state.ts";
import type { RuntimeBlockTable } from "../command/runtime-native.ts";
import type { SignClickTable } from "../features/text/sign-click-table.ts";
import type { BlockReadMappings } from "../mappings/mappings.ts";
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
  blockStates?: BlockReadMappings;
  macroBlocks?: RuntimeBlockTable;
  savedForceload?: SavedForceloadArea[];
  /** モデルの種類と内容から、リソースパック内の選択番号を引く。 */
  displayModels?: [string, number][];
}

const initPackKeys = ["objectives", "entities", "nativeCommands", "chains", "itemIds", "lecternIds", "signClicks", "blockStates", "macroBlocks", "savedForceload", "displayModels"] as const satisfies readonly (keyof InitPackData)[];

/** data.js の本文。キーの順は固定し、undefined のものは書かない（パックの UUID が内容から決まるため） */
export function initPackDataModule(data: InitPackData): string {
  return initPackKeys.filter(key => data[key] !== undefined).map(key => `export const ${key} = ${JSON.stringify(data[key])};\n`).join("");
}
