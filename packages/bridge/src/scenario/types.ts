// 正解データのシナリオの形式（#38）。scenarios/<分類>/<名前>.json に置く。
// Java 版サーバーで実行した結果を正解として <名前>.java.json に保存し、BE で実行した結果と比べる。

export type Vec3 = [number, number, number];

export type CommandBlockKind = "impulse" | "chain" | "repeat";
/** 向き（Java の facing と同じ名前） */
export type Facing = "down" | "up" | "north" | "south" | "west" | "east";

export interface ScenarioCommandBlock {
  pos: Vec3;
  kind: CommandBlockKind;
  facing: Facing;
  command: string;
  conditional?: boolean;
  /** 常時実行（既定 true） */
  alwaysActive?: boolean;
}

export type Action =
  /** コマンドを1つ実行する（先頭の / は不要） */
  | { run: string }
  /** 指定 tick だけ進める。Java は /tick step で決定的に、BE は実時間で待つ */
  | { ticks: number }
  /** Java の保存済みワールドを再起動する。BE 未実行シナリオ専用 */
  | { restart: true }
  /** コマンドブロックを置く。Java は setblock、BE は .mcstructure で置く */
  | { commandBlocks: ScenarioCommandBlock[] }
  /**
   * 試験プレイヤーが入力するコマンド（先頭の / は不要。play 専用、#724）。Java は `execute as <player> at @s run`、
   * BE は変換後の入口（trigger は `/je2be:trigger`）をプレイヤー本人を実行者として実行する。成否は observe.inputs で比べる
   */
  | { input: { player: string; command: string } }
  /**
   * 試験プレイヤーが、タグで1体に決まるエンティティを今の手持ちで右クリックする（play 専用、#1182）。
   * Java は Carpet の偽プレイヤーがエンティティの足元から 0.5 上を見て use once、BE は SimulatedPlayer.interactWithEntity。
   * 届く距離へは先に play の run で動かしておく
   */
  | { interact: { player: string; tag: string } }
  /**
   * 試験プレイヤーが、ブロックの位置にある薄いもの（額縁など）を今の手持ちで右クリックする（play 専用、#1222）。face はその表の向き。
   * Java は支えの面のすぐ手前を見て use once、BE は SimulatedPlayer.useItemInSlotOnBlock。届く距離へは先に play の run で動かしておく
   */
  | { useOn: { player: string; block: Vec3; face: Face } };
export type Face = "down" | "up" | "north" | "south" | "west" | "east";

export interface Observe {
  /** 見るスコアの目的変数 */
  scores?: string[];
  /** 試験プレイヤーの所持品・経験値・保存リスポーン位置 */
  players?: string[];
  worldSpawn?: boolean;
  /** Java の command storage の ID（名前空間:パス） */
  storage?: string[];
  /** 見るブロックの範囲（両端を含む） */
  blocks?: { from: Vec3; to?: Vec3 }[];
  /** 見るエンティティ（このタグのどれかを持つもの） */
  entityTags?: string[];
  /** タグで選んだ各エンティティの名前・座標と、指定した目的変数のスコアも比べる */
  entityDetails?: boolean;
  entityScores?: string[];
  /** 一意に付けたエンティティタグ → 観測する Java の効果 ID */
  entityEffects?: Record<string, string[]>;
  /** 一意に付けたエンティティタグ。小数の座標と向き（ピッチ・ヨー）を比べる。見つからなければ null */
  entityPoses?: string[];
  /** play の input 操作の成否を順に比べる */
  inputs?: boolean;
}

export interface EditionSteps {
  setup?: string[];
  actions?: Action[];
}

export interface ScenarioDatapack {
  /** 名前空間:パス → 構造物ファイルのルート compound を表す SNBT。 */
  structures?: Record<string, string>;
  predicates?: Record<string, unknown>;
  /** 名前空間:パス → ルートテーブル JSON */
  lootTables?: Record<string, unknown>;
  /** 名前空間:パス → レシピ JSON（書式はシナリオの Java 版に合わせる） */
  recipes?: Record<string, unknown>;
  /** 名前空間:パス → 進捗 JSON。 */
  advancements?: Record<string, unknown>;
  /** 名前空間:パス → .mcfunction の行（先頭の / なし） */
  functions: Record<string, string[]>;
  /** 名前空間:パス → 関数タグの内容。minecraft:load / minecraft:tick もここに書く */
  functionTags?: Record<string, { values: (string | { id: string; required?: boolean })[]; replace?: boolean }>;
  entityTypeTags?: ScenarioDatapack["functionTags"];
  blockTags?: ScenarioDatapack["functionTags"];
}

/** 作品の版と、その版のサーバーで有効にするパック（#1448） */
export interface ScenarioJava {
  /** tools/java-grammars.json か固定版の版 */
  version: string;
  /** vanilla のほかに有効にする組み込みのパック（1.20.4 の bundle・update_1_21 など） */
  enabledPacks?: string[];
}

export interface Scenario {
  /** ファイル名から付ける（JSON には書かなくてよい） */
  id?: string;
  description: string;
  /** Java の記録と、変換に渡すワールドに使う版。省略時は固定版。bedrockRuntime とは併用できない。players は legacy-carpet.json の版だけ（#1630） */
  java?: ScenarioJava;
  /** 初期化。読み込み範囲（0..63）の中で行う */
  setup: string[];
  /** Java の setup の直後に読み込み完了を待つチャンク。座標はブロック座標で指定する */
  javaWaitForChunks?: { dimension: string; pos: Vec3 }[];
  /** Java は Carpet、BE は GameTest の試験プレイヤーを setup 前に生成する */
  players?: string[];
  /** Java の setup の後にワールドに追加して reload する */
  datapack?: ScenarioDatapack;
  actions: Action[];
  observe: Observe;
  /**
   * 変換を通すシナリオ（#61）。書いたときは、Java で setup と actions まで行ったワールドを保存して変換器に通し、
   * BE はその変換後のワールドから play を行う。Java は同じセッションのまま play を続ける。
   * BE で行う操作を変えたいときは bedrock ではなく変換器を直す（併用はできない）
   */
  play?: Action[];
  /** play で、変換器が全コマンドブロックのチェーンをこの方式に振り分けたことを確かめる（native は BE コマンドのまま、runtime はランタイムで実行） */
  chainRoute?: "native" | "runtime";
  /**
   * Tier3 の BE 側の実装（#1152）。play 専用。Java は元の仕掛けのまま動かし、BE に変換するワールドだけを書き直す。
   * 正解は元の仕掛けの Java の記録なので、この項目を足しても記録し直さない
   */
  bedrockRewrite?: {
    /** シナリオのディレクトリからの相対パス（TypeScript） */
    script: string;
    /** 実装が置き換えるか追加する関数 */
    functions: string[];
    /** 一緒に直す関数の Java の行 */
    javaFunctions?: Record<string, string[]>;
    /** 一緒に直すコマンドブロック（オーバーワールド） */
    commands?: { pos: Vec3; command: string }[];
  };
  /** BE で実行する内容を変える場合（変換器ができるまでの手書きの対応）。省略時は同じものを実行する */
  bedrock?: EditionSteps;
  /** Extra observer chunk areas (0..63) in runtime-actions tests; never changes the product world. */
  loadedDimensions?: ("nether" | "the_end")[];
  /** 変換済みランタイムを起動し、指定 tick の確定世代を観測する */
  bedrockRuntime?: "load-tick" | "actions" | "tick-end";
  /** BE の比較を実行できない理由。テストではスキップになる */
  bedrockPending?: string;
  /** 既知の差分（調査済みのもの）。パスごとに理由を書く。ここにない差分はテストの失敗になる */
  knownDiffs?: Record<string, string>;
  /** 製品の受け入れ確認で必須の正規化パス。scores.t / blocks / entities 等。playでは必須 */
  requiredObservations?: string[];
}

export interface ObservedEffect {
  amplifier: number;
  /** 残り tick。-1 は無期限 */
  duration: number;
}

/** 一意なタグ → Java の効果 ID → 状態。効果がないときは null */
export type ObservedEffects = Record<string, Record<string, ObservedEffect | null>>;

/** 両エディションの結果をそろえた形。比較はこの形どうしで行う */
export interface PlayerState {
  inventory: Record<string, number>;
  level: number;
  points: number;
  spawn: Vec3 | null;
  /** 区画5の追加観測。通常のシナリオでは省略する。 */
  slots?: { slot: number; id: string; count: number; name: string; lore: string[] }[];
  gameMode?: string;
}

export interface NormalizedState {
  players?: Record<string, PlayerState>;
  worldSpawn?: Vec3;
  /** 目的変数 → 参加者 → 値 */
  scores?: Record<string, Record<string, number>>;
  storage?: Record<string, unknown>;
  /**
   * "x,y,z" → Java 形式のブロック（"minecraft:stone"、"minecraft:oak_stairs[facing=east,half=top]"）。
   * BE から一意に戻せなければ unmapped に BE の表記を入れ、同じ BE の状態に戻る Java の状態がわかれば candidates に入れる。
   */
  blocks?: Record<string, string | { unmapped: string; candidates?: string[] }>;
  /** "x,y,z" → 看板の行または書見台のページ。内容がなければ null */
  blockText?: Record<string, unknown[] | null>;
  /** "種類 タグ1,タグ2" → 数 */
  entities?: Record<string, number>;
  entityEffects?: ObservedEffects;
  entityDetails?: Record<string, { name: string; block: Vec3; scores: Record<string, number> }[]>;
  /** タグ → 座標と向き。向きは [ピッチ, ヨー]、ヨーは -180〜180 にそろえる */
  entityPoses?: Record<string, EntityPose | null>;
  /** play の input 操作の成否（実行順） */
  inputs?: boolean[];
}

export interface EntityPose {
  pos: Vec3;
  rot: [number, number];
}

export interface Diff {
  path: string;
  java: unknown;
  bedrock: unknown;
}

export interface CompareResult {
  diffs: Diff[];
  /** 対応表がなく比べられなかった値 */
  incomparable: string[];
}
