// 作者が読む変換レポート（design.md 5.11、#351）。
// 変換の JSON（ConvertReport）の reason・issues を安定した警告コードと日本語の文に対応づけ、Markdown にする。
// 作者は Java 側だけを直せる前提で書く（#117）。英語の内部の理由は Markdown にそのまま出さない。
import type { LoadBlockIssue } from "./load-blocks.ts";
import type { ChainHazard, HazardKind, HazardSite } from "./chain-hazards.ts";
import { deferredMacro, deferredNbt, deferredReward, deferredSuccess, sharedStatePrefix, type ChainDecision } from "./command-chains.ts";
import { SAVED_FORCELOAD_LIMITS } from "./saved-forceload.ts";
import type { ConvertReport, UnsupportedObjective } from "./convert.ts";
import { isAcceptedGameRule, type initialEntityKeys } from "@je2be/core";
import type { PartTarget } from "./tier3-rewrites.ts";
import type { PlacedItemIssue, PlacedItemIssueKind } from "./placed-items.ts";

/** action：変換できず省いた・動かない恐れ。caution：変換したが変わり得る。info：処理の記録 */
export type WarningSeverity = "action" | "caution" | "info";
export type WarningArea = "command_block" | "chain" | "datapack" | "entity" | "score" | "storage" | "sign" | "item" | "game_rule" | "world_setting" | "forceload" | "dimension" | "world_file" | "rewrite";

export interface ReportWarning {
  /** 安定した警告コード。分類できない理由は UNCLASSIFIED（試験で落とす） */
  code: string;
  severity: WarningSeverity;
  area: WarningArea;
  /** どこが（Java の次元・座標、パック名と path:行） */
  where: string;
  /** 何が（元のコマンド、エンティティの種類と属性） */
  what?: string;
  /** なぜ（日本語） */
  message: string;
  /** Java 側で直す内容。決まっていなければ「対処は未定」 */
  remedy: string;
  /** 元の reason・issue。日本語のときだけ Markdown に詳細として出す */
  detail?: string;
}

/** 値で文が変わる規則は、一覧（reportCodes）に載せる文を summary に書く。 */
type Rule = { code: string; pattern: RegExp; remedy?: string }
  & ({ message: string } | { message: (match: RegExpExecArray) => string; summary: string });
/** 理由の文字列に頼らず、警告を作る場所で決まるコード */
interface FixedRule { code: string; message: string; remedy?: string }

const DEFERRED_EFFECT = "先頭の比較器は点灯せず、同じ tick の後のコマンドブロックからはこのチェーンの変化が見えない（BE での動作は確認していない）";
/** ランタイムに回したチェーンの理由ごとのコード。理由の文言は command-chains.ts・command-rewrite.ts */
function runtimeRule(chain: Pick<ChainDecision, "deferred" | "reason">): FixedRule {
  if (!chain.deferred) return { code: "CHAIN_RUNTIME", message: "BE のコマンド 1 個にできない命令があり、チェーン全体をランタイムで実行する（BE での動作は確認していない）" };
  if (chain.reason === deferredSuccess) return { code: "CHAIN_RUNTIME_DEFERRED_SUCCESS", message: `BE に任せた命令の成否を後ろの命令が使うため、チェーン全体をランタイムで、その tick のコマンドブロックがすべて動いた後に実行する。成否は BE の successCount で得る。${DEFERRED_EFFECT}` };
  if (chain.reason === deferredNbt) return { code: "CHAIN_RUNTIME_DEFERRED_NBT", message: `${deferredNbt}。${DEFERRED_EFFECT}` };
  if (chain.reason === deferredMacro) return { code: "CHAIN_RUNTIME_DEFERRED_MACRO", message: `${deferredMacro}。${DEFERRED_EFFECT}` };
  if (chain.reason === deferredReward) return { code: "CHAIN_RUNTIME_DEFERRED_REWARD", message: `${deferredReward}。${DEFERRED_EFFECT}` };
  if (chain.reason.startsWith(sharedStatePrefix)) return { code: "CHAIN_RUNTIME_DEFERRED_SHARED", message: `後に回したチェーンと同じ状態（スコア・タグ・storage・進捗・アイテム）を読み書きするため、前後関係を保つようにまとめて、その tick のコマンドブロックがすべて動いた後に実行する。${DEFERRED_EFFECT}` };
  return { code: "CHAIN_RUNTIME_DEFERRED", message: `委譲後のワールド読み取り、またはブロック条件の同期判定に書き込み可能な段階が必要なため、チェーン全体をランタイムで、その tick のコマンドブロックがすべて動いた後に実行する。${DEFERRED_EFFECT}` };
}

/** BE で /trigger の代わりに入力するコマンドの案内（#724） */
export const TRIGGER_GUIDE = "BE には Java の /trigger がないため、プレイヤーはチャットで /je2be:trigger <目的変数> [add|set <値>] と入力する。有効化と 1 回の消費は Java と同じ";
export const UNDECIDED = "対処は未定（変換器の対応を待つ）";
// execute on target / attacker の実行者が interaction と確定しない行（#1064）
const CLICK_TARGET = "execute on target で、対象が interaction だと確認できない。interaction なら最後に右クリックしたプレイヤーを選ぶが、モブの攻撃対象は安定版 Script API で読めず、モブが対象なら命令は失敗する";
const CLICK_ATTACKER = "execute on attacker で、対象が interaction だと確認できない。interaction なら最後に左クリックしたプレイヤーを選ぶが、モブやプレイヤーを最後に攻撃した相手は安定版 Script API で読めず、それらが対象なら命令は失敗する";
const CLICK_TARGET_REMEDY = "interaction が対象なら、Java 側でセレクタに type=interaction を付ける。モブが対象なら、攻撃対象を明示的に管理する";
const CLICK_ATTACKER_REMEDY = "interaction が対象なら、Java 側でセレクタに type=interaction を付ける。それ以外が対象なら、攻撃した相手を明示的に管理する";
const CUSTOM_DIMENSION_REMEDY = "Java 側で、カスタムディメンションの内容と処理をオーバーワールド・ネザー・エンドのいずれかに移す";
const JAPANESE = /[぀-ヿ㐀-鿿]/;
export const isJapanese = (text: string): boolean => JAPANESE.test(text);

const versionUpgrade: Rule = {
  code: "CMD_VERSION_UPGRADE", pattern: /^\d[\d.]* → \d[\d.]*: /,
  message: "旧版の書き方を新しい版の形に正確に直せない", remedy: "Java 側で対象の版の書き方に直す",
};

type UnsupportedInitialKey = { [K in keyof typeof initialEntityKeys]: typeof initialEntityKeys[K] extends "unsupported" ? K : never }[keyof typeof initialEntityKeys];
/** 保存エンティティ・召喚の初期状態（core の initialEntityKeys）で再現しないキーの日本語名。キーを足すと型で落ちる。 */
const UNSUPPORTED_INITIAL_KEYS: Record<UnsupportedInitialKey, string> = {
  Invulnerable: "ダメージを受けない設定", DeathLootTable: "倒したときのドロップ（ルートテーブル）", Marker: "防具立てのマーカー化（当たり判定なし）",
  Silent: "音を出さない設定", NoAI: "AI の停止", active_effects: "ステータス効果", Small: "防具立ての小型化", ShowArms: "防具立ての腕の表示",
  NoBasePlate: "防具立ての台座の非表示", CustomNameVisible: "名前の常時表示", Pose: "防具立てのポーズ",
};
/** prepareEntityInitialState（core の features/entity/initial-state.ts）が返す英語の理由。保存エンティティと召喚 NBT で共通 */
const initialStateRules: Rule[] = [
  { code: "ENTITY_HEALTH_APPROXIMATED", pattern: /^Health: clamped to the native Bedrock health range/, message: "満タンでない体力（Health）を BE の体力の範囲に収めて設定した。最大体力が Java と違う種類では割合が変わり、体力を持たない種類には設定しない" },
  { code: "ENTITY_HEALTH_INVALID", pattern: /^Health: expected a finite positive health/, message: "体力（Health）が 0 以下か数でなく、BE では初期化できない" },
  { code: "ENTITY_ARMOR_STAND_ONLY", pattern: /^(Invisible|NoGravity): implemented for armor stands only$/, summary: "透明化（Invisible）・重力の無効化（NoGravity）は防具立てでだけ再現し、ほかの種類では再現しない", message: (m) => `${m[1] === "Invisible" ? "透明化" : "重力の無効化"}（${m[1]}）は防具立てでだけ再現し、この種類では再現しない` },
  { code: "ENTITY_STATE_INVALID", pattern: /^(\w+): expected an integer boolean$/, summary: "真偽値のキーの値が整数でなく、再現しない", message: (m) => `${m[1]} の値が整数の真偽値でなく、再現しない`, remedy: "Java 側で値を 0b または 1b にする" },
  { code: "ENTITY_NAME", pattern: /^(CustomName: |unsupported entity NBT: CustomName )/, message: "名前（CustomName）の一部を再現できない" },
  {
    code: "ENTITY_STATE_UNSUPPORTED", pattern: new RegExp(`^(${Object.keys(UNSUPPORTED_INITIAL_KEYS).join("|")}): `),
    summary: `BE で設定する汎用の方法がない初期状態（${Object.keys(UNSUPPORTED_INITIAL_KEYS).join("・")}）は再現しない`,
    message: (m) => `${UNSUPPORTED_INITIAL_KEYS[m[1] as UnsupportedInitialKey]}（${m[1]}）は BE で設定する汎用の方法がなく、再現しない`,
  },
];

// give・item replace は動くが、渡したアイテムに残る差（core の features/item/components.ts、#895）
const ITEM_APPEARANCE = "アイテムは渡すが、名前・説明・ツールチップ・モデル・光沢などの見た目の一部を再現しない";
const ITEM_LOSS_REMEDY = "JSON レポートの詳細で該当するコンポーネントを確認する";
const ITEM_EFFECT = "アイテムは渡すが、属性・食べ物・最大数などの働きを変えるコンポーネントを再現しない。BE の元のアイテムと同じ働きをする";

/**
 * ランタイム専用コマンドの未対応の形（core の runtimeCommandRejection、#838）。ここに当たらない形は *_RUNTIME_COMMAND の汎用文で受ける。
 * pattern は「unsupported runtime command: 」に続く理由に当てる。
 */
const RUNTIME_COMMAND_FORMS: { suffix: string; pattern: string; message: string; remedy: string }[] = [
  { suffix: "SCORE_WILDCARD", pattern: "scoreboard: unsupported score form: holder \\*", message: "scoreboard players で、全保持者を表す * を対象か参照元に使っている。ランタイムは * に対応していない", remedy: "Java 側で * の代わりに対象の保持者名かセレクタを指定する" },
  { suffix: "SCORE_CRITERION", pattern: "scoreboard: unsupported score form: criterion ", message: "scoreboard objectives add の判定基準（health や統計など）に、ランタイムが対応していないものがある。目的変数が作られないため、これを使う後の命令も失敗する", remedy: "Java 側で、判定基準を dummy にしてコマンドで値を更新する形にできるか確かめる" },
  { suffix: "SCORE_OBJECTIVE_NAME", pattern: "scoreboard: unsupported score form: display name", message: "scoreboard objectives add の表示名に、色・書式や動的な値（セレクタなど）がある。目的変数が作られないため、これを使う後の命令も失敗する", remedy: "Java 側で表示名を色・書式のない固定の文字にする" },
  { suffix: "SCORE_DISPLAY", pattern: "scoreboard: BE keeps numeric scores", message: "スコアボードの表示設定（表示名の書式、数値の書式 numberformat、ハート表示、チーム色のサイドバーなど）は BE のスコアボードで再現できない。スコアの値には影響しない", remedy: "Java 側で、見せたい文字を tellraw や title などスコアボード以外で表示する" },
  { suffix: "STORAGE", pattern: "data: unsupported storage form", message: "data … storage に、ランタイムが対応していない値の取得元（from block など）か書き方がある", remedy: "JSON レポートで未対応の形を確認する" },
  { suffix: "TEXT_NBT", pattern: "(?:tellraw|title): nbt text component: ", message: "tellraw・title の nbt 成分が、ランタイムで読めない値（未対応のエンティティ・ブロックの NBT など）を参照している。文は表示されない", remedy: "JSON レポートで読めないパスを確認し、Java 側で値を storage かスコアに移してから表示する" },
  { suffix: "DISPLAY_TEXT", pattern: "summon: (?:Error: )?text: ", message: "text_display の text に、BE の文字にできない成分（nbt・keybind・object などの動的なテキスト）がある。表示エンティティは召喚されない", remedy: "Java 側で text を固定の文字やスコアの表示だけにする" },
  { suffix: "DISPLAY_MATRIX", pattern: "summon: (?:Error: )?transformation: matrix decomposition", message: "表示エンティティの transformation が 16 個の数の行列で、回転や軸ごとに違う拡大を含む。ランタイムが読める行列は平行移動と均一な拡大だけで、表示エンティティは召喚されない", remedy: "Java 側で transformation を translation・left_rotation・scale・right_rotation に分けて書く" },
];
const runtimeCommandRules = (prefix: "DP" | "CHAIN", effect: string): Rule[] => RUNTIME_COMMAND_FORMS.map(form => ({
  code: `${prefix}_RUNTIME_COMMAND_${form.suffix}`, pattern: new RegExp(`^unsupported runtime command: ${form.pattern}`), message: `${form.message}。${effect}`, remedy: form.remedy,
}));

/** core の rewriteRecipe の、データパックのレシピを指す行（#896）。take はレシピを覚えていない状態が変わらないので、進行には影響しない */
const RECIPE_TAKE = /^recipe take \S+: データパックのレシピは BE に移していない/;
const recipeRules = (prefix: "DP" | "CMD"): Rule[] => [
  { code: `${prefix}_RECIPE_UNCONVERTED`, pattern: /^recipe .*: 定義を BE に変換できなかったレシピを/, message: "recipe がデータパックのレシピを指しているが、その定義を BE に変換できなかった。行は失敗し、プレイヤーはこのレシピで作れない", remedy: "同じレシピの DP_RECIPE_UNSUPPORTED の理由を見て定義を直すか、Java 側で作るアイテムを別の手段（give、loot、村人の取引など）で渡す" },
  { code: `${prefix}_RECIPE_GIVE`, pattern: /^recipe give \S+: データパックのレシピは BE に移していない/, message: "recipe give がデータパック独自のレシピを指しているが、レシピの定義を BE に移していない。行は失敗し、プレイヤーはこのレシピで作れない", remedy: "Java 側で、このレシピで作るアイテムを別の手段（give、loot、村人の取引など）で渡す" },
  { code: `${prefix}_RECIPE_TAKE`, pattern: RECIPE_TAKE, message: "recipe take がデータパック独自のレシピを指しているが、レシピの定義を BE に移していない。行は失敗するが、プレイヤーがレシピを覚えていない状態は Java と同じ", remedy: "行の成否を使っていなければ不要" },
];

/** 分野ごとの規則。上から順に当てはめ、日本語の理由は分野の汎用コードで受ける。 */
const RULES: Record<WarningArea, Rule[]> = {
  rewrite: [],
  item: [],
  game_rule: [], // ゲームルールの問題には変換時にコードを付ける。
  world_setting: [],
  dimension: [], world_file: [], // コードは警告を作るときに付ける。
  command_block: [
    { code: "CMD_GRAMMAR_UNAVAILABLE", pattern: /^DataVersion .* の文法がない/, message: "ワールドの版のコマンド文法がなく、コマンドを書き換えていない" },
    versionUpgrade,
    { code: "CMD_SUMMON_NBT", pattern: /^summon NBT 未対応キー:/, message: "召喚の NBT の一部のキーを再現しない" },
    { code: "CMD_SUMMON_NBT_APPROXIMATED", pattern: /^summon NBT 近似キー:/, message: "召喚の NBT の一部のキー（体力など）を BE の範囲に合わせて近似する" },
    // 表示エンティティの召喚（core の features/entity/rewrite.ts と display.ts の displayWarnings、#461・#714）
    { code: "CMD_DISPLAY_RUNTIME", pattern: /^display summon uses runtime initialization$/, message: "表示エンティティの召喚は BE のコマンド 1 個に書き換えず、ランタイムで初期化する", remedy: "チェーンの警告を確認し、チェーンをランタイムで実行できる形にする" },
    { code: "CMD_DISPLAY_TEXT_APPROXIMATED", pattern: /^display: TextPrimitive approximates /, message: "text_display の見た目は BE の文字表示で近似する（静的な文字・背景・奥行き・回転・均一な拡大）。不透明度・文字揃え・折り返し・四元数の回転・不均一な拡大・向き付きのビルボードは異なり、表示数の上限で描画されないことがある" },
    { code: "CMD_DISPLAY_APPROXIMATED", pattern: /^display: /, message: "表示エンティティの NBT は型を保って保持するが、補間・明るさ・影・カリング・Java の文字の配置は再現しない" },
    { code: "CMD_ITEM_APPEARANCE", pattern: /^アイテムの見た目: /, message: ITEM_APPEARANCE, remedy: ITEM_LOSS_REMEDY },
    { code: "CMD_ITEM_EFFECT", pattern: /^アイテムの効果: /, message: ITEM_EFFECT, remedy: ITEM_LOSS_REMEDY },
    { code: "CMD_GAME_RULE", pattern: /^gamerule \S+: .*値は受け取るが、BE の動作は変わらない$/, message: "gamerule が、BE に対応する設定のないルールを変えている。コマンドは Java と同じく成功するが、BE の動作は変わらない", remedy: "違いが困る場合は、詳細の理由を確認する" },
    { code: "CMD_SIGN_UNSUPPORTED", pattern: /^看板の配置を変換できない/, message: "看板の配置を変換できない" },
    ...recipeRules("CMD"),
    { code: "CMD_NOT_NATIVE", pattern: JAPANESE, message: "BE のコマンド 1 個に書き換えられない" },
  ],
  chain: [
    { code: "CHAIN_SHAPE", pattern: /^チェーンの構成が未対応/, message: "チェーンのつながり方（分岐・合流・ループなど）に未対応のものがある", remedy: "Java 側でチェーンを一本道につなぎ直せるか確かめる" },
    { code: "CHAIN_DELEGATED_RESULT", pattern: /^BE に任せた命令の結果の値/, message: "BE に任せた命令の結果の値を後ろの命令が使う。BE では成否の数しか得られない", remedy: "Java 側で、命令の結果の値ではなく成否（execute store success や条件付きブロック）を使う形にする" },
    { code: "CHAIN_RUNTIME_PACK", pattern: /^ランタイムパック/, message: "ランタイムパックを作れず、チェーンをランタイムで実行できない" },
    { code: "CHAIN_DIMENSION", pattern: /^ランタイムで未対応のディメンション/, message: "カスタムディメンションのチェーンはランタイムで実行できない" },
    { code: "CHAIN_CONDITIONAL", pattern: /^条件付きブロックが/, message: "条件付きブロックが、ランタイムで再現できない成否を参照する" },
    { code: "CHAIN_FUNCTION", pattern: /^(呼び出し先の|再帰する関数|関数呼び出しが)/, message: "呼び出す関数を静的に判定できない" },
    { code: "CHAIN_EXECUTE_TARGET", pattern: /^unsupported execute on target \(stable Script API\)$/, message: `チェーンの ${CLICK_TARGET}`, remedy: CLICK_TARGET_REMEDY },
    { code: "CHAIN_EXECUTE_ATTACKER", pattern: /^unsupported execute on attacker \(stable Script API\)$/, message: `チェーンの ${CLICK_ATTACKER}`, remedy: CLICK_ATTACKER_REMEDY },
    { code: "CHAIN_EXECUTE_DIMENSION", pattern: /^unsupported dimension: /, message: "BE にないカスタムディメンションを execute in で指定している", remedy: CUSTOM_DIMENSION_REMEDY },
    { code: "CHAIN_ENTITY_NBT", pattern: /^unsupported entity NBT: /, message: "エンティティの NBT の読み書きのうち、ランタイムで未対応の形を使う" },
    { code: "CHAIN_BLOCK_NBT", pattern: /^unsupported block NBT: /, message: "ブロック NBT の読み書き・条件・格納（storage への from block を含む）のうち、ランタイムで未対応の形を使う。対応するのは容器の Items と lock、LOAD ストラクチャーブロックの name だけ" },
    ...runtimeCommandRules("CHAIN", "BE に任せるとランタイムの状態とずれるため任せない"),
    { code: "CHAIN_RUNTIME_COMMAND", pattern: /^unsupported runtime command: /, message: "ランタイムだけが扱うコマンド（スコア、storage、schedule、進捗、ディスプレイ）の未対応の形を使う。BE に任せるとランタイムの状態とずれるため任せない" },
    { code: "CHAIN_GRAMMAR_UNAVAILABLE", pattern: /^DataVersion .* の文法がない/, message: "ワールドの版のコマンド文法がなく、チェーンを振り分けていない" },
    versionUpgrade,
    { code: "CHAIN_UNSUPPORTED", pattern: JAPANESE, message: "チェーンの命令にランタイム・BE のどちらでも実行できないものがある" },
  ],
  datapack: [
    { code: "DP_SCORE_DISPLAY", pattern: /^score display approximated$/, message: "スコアの別名は表示に反映せず、元の保持者名と数値を使う" },
    { code: "DP_GAME_RULE", pattern: /^game rule without effect$/, message: "関数の gamerule の行が、BE に対応する設定のないルールを変えている。行は Java と同じく成功するが、BE の動作は変わらない", remedy: "違いが困る場合は、JSON レポートの error で内容を確認する" },
    { code: "DP_PREDICATE_UNSUPPORTED", pattern: /^predicate unsupported$/, message: "predicate に評価できない条件がある", remedy: "JSON レポートの理由を確認し、対応する条件へ変更する" },
    { code: "DP_LOOT_TABLE", pattern: /^loot table unsupported$/, message: "ルートテーブルに再現できない部分がある。未対応の修飾子は適用せずにアイテムを渡し、未対応の項目・条件・抽選回数・参照に当たった loot コマンドと LootTable の設定は失敗する", remedy: "JSON レポートの error で該当する項目を確認し、Java 側で対応する修飾子（set_count・set_components・set_name・set_lore・set_custom_data）だけの定義に変える" },
    { code: "DP_LOOT_COMMAND", pattern: /^loot command unsupported$/, message: "関数の loot コマンドを再現できない。この行は実行時に失敗する", remedy: "Java 側で、データパックのルートテーブルを使う loot … loot <テーブル> の形に変えるか、give・item replace・summon item に置き換える" },
    { code: "DP_LOOT_OVERRIDE", pattern: /^vanilla loot table override limited$/, message: "バニラのルートテーブルの置き換えは loot コマンドと、関数で容器に LootTable を設定する行からだけ使う。BE のブロックの破壊・モブ・釣り・容器の中身は変わらない", remedy: "Java 側で、中身を変えたい容器には、あらかじめアイテムを入れておく" },
    { code: "DP_BUILTIN_PACK", pattern: /^builtin pack not bundled$/, message: "Java 組み込みのデータパック（実験的機能など）は同梱しない" },
    { code: "DP_OVERLAY", pattern: /^(overlay selection unavailable|invalid overlay)$/, message: "pack.mcmeta のオーバーレイを選べず、オーバーレイの中身を使っていない", remedy: "Java 側で overlays の directory と formats を確かめる" },
    { code: "DP_FILTER", pattern: /^pack filter unsupported$/, message: "pack.mcmeta の filter.block によるリソースの遮断を再現できない。進捗・クラフト・ドロップなどの動作が Java と異なる場合がある", remedy: "対象パターンを確認し、影響を受ける進行条件やクラフト・ドロップの制限を BE で確認し、必要に応じて調整する" },
    { code: "DP_PACK_FORMAT", pattern: /^invalid pack format$/, message: "pack.mcmeta の pack_format を読み取れず、パックの関数・タグ・進捗・predicate を読んでいない", remedy: "Java 側で pack.mcmeta の pack_format（または min_format・max_format）を確かめる" },
    { code: "DP_GRAMMAR_UNAVAILABLE", pattern: /^unavailable$/, message: "パックの版に合うコマンド文法がなく、パックの関数・タグ・進捗・predicate を読んでいない" },
    { code: "DP_GRAMMAR_AMBIGUOUS", pattern: /^ambiguous$/, message: "pack_format だけでは文法の版が一つに決まらず、パックの関数・タグ・進捗・predicate を読んでいない" },
    { code: "DP_ADVANCEMENT_JSON", pattern: /^invalid advancement definition$/, message: "進捗の定義を読み取れず同梱していない", remedy: "Java 側で進捗の基準・達成条件・親・報酬関数の書式を確かめる" },
    { code: "DP_CLICK_EVENT", pattern: /^click event unsupported$/, message: "クリック操作を再現できない", remedy: "JSON レポートで操作と命令を確認する" },
    { code: "DP_ADVANCEMENT_TRIGGER", pattern: /^advancement trigger unsupported$/, message: "進捗の自動達成条件に未対応の項目があり、この基準は自動達成しない", remedy: "JSON レポートで基準名と未対応条件を確認する" },
    { code: "DP_ADVANCEMENT_TRIGGER_APPROXIMATED", pattern: /^advancement trigger approximated$/, message: "在庫の進捗は装備だけの変更を検知せず、装備とプレイヤー条件は後の在庫イベント処理時に取得する", remedy: "装備だけの変更や同 tick 中の位置変更に依存する場合は動作を確認する" },
    { code: "DP_ADVANCEMENT_ITEM_COMPONENTS", pattern: /^advancement item components approximated$/, message: "進捗のアイテム成分の条件は、ランタイムが成分を保存できたアイテムだけが満たす", remedy: "JSON レポートで基準名を確認し、対象のアイテムを渡す命令の警告も確認する。積み重なるアイテムには独自データを保存できない" },
    { code: "DP_TAG_JSON", pattern: /^invalid tag JSON$/, message: "関数タグの JSON を読み取れない", remedy: "Java 側でタグの JSON の書式を直す" },
    { code: "DP_ENTITY_TYPE_TAG_JSON", pattern: /^invalid entity type tag JSON$/, message: "エンティティ種別タグの JSON を読み取れない", remedy: "Java 側でタグの JSON の書式を直す" },
    { code: "DP_ENTITY_TYPE_TAG_UNAVAILABLE", pattern: /^entity type tags unavailable$/, message: "変換元の Java 版のエンティティ種別タグを読み取れない", remedy: "変換元と同じ Java 版のサーバーとレポートを準備する" },
    { code: "DP_ENTITY_TYPE_TAG_UNLOADED", pattern: /^entity type tag (?:not loaded|cycle)$/, message: "エンティティ種別タグに読み込めない参照がある", remedy: "Java 側でタグの必須参照と入れ子を確認する" },
    { code: "DP_TAG_ENTRY_OMITTED", pattern: /^function tag entry omitted$/, message: "関数タグが変換から除外した関数を含む。変換後はその関数を除いたタグの残りだけを呼ぶ", remedy: "同じパックの除外理由（関数の行の警告）を解消する" },
    { code: "DP_TAG_NOT_LOADED", pattern: /^function tag not loaded$/, message: "関数タグが存在しない関数・タグを必須で参照しており、Java と同じくこのタグを読み込まない", remedy: "Java 側で参照先の関数を用意するか、参照を {\"id\": …, \"required\": false} にする" },
    { code: "DP_TAG_CYCLE", pattern: /^function tag cycle$/, message: "関数タグが循環して参照しており、ランタイムを初期化できない", remedy: "Java 側でタグの循環を解く" },
    { code: "DP_PARSE_FAILED", pattern: /^command parse failed$/, message: "パックの版のコマンドとして読めない行があり、この関数を同梱していない", remedy: "Java 側でこの行が対象の版で動くか確かめる" },
    { code: "DP_LINE_CONTINUATION_EOF", pattern: /^line continuation at end of file$/, message: "最終行が行末の \\ で終わり、Java でもこの関数は読み込まれない", remedy: "Java 側で最終行の行末の \\ を消す" },
    { code: "DP_MACRO_PLACEHOLDER", pattern: /^invalid macro placeholder$/, message: "マクロ行の $(…) の書き方が正しくない", remedy: "Java 側で $(名前) の書き方を直す" },
    { code: "DP_MACRO_SHAPE", pattern: /^(macro hole can change command shape|macro values produce different command shapes|cannot determine fixed command shape)/, message: "マクロの値によってコマンドの形が変わり得るため、事前に変換できない", remedy: "Java 側でマクロの値がコマンド名やサブコマンドを変えないようにする" },
    { code: "DP_MACRO_BOUNDARY", pattern: /^(macro hole crosses an argument boundary|macro values produce different argument boundaries|macro value changes argument boundaries)/, message: "マクロの値が引数の区切りをまたぐため、事前に変換できない", remedy: "Java 側でマクロの値を引数 1 個の中に収める" },
    { code: "DP_SUMMON_NBT", pattern: /^summon NBT approximated$/, message: "召喚の NBT の一部のキーを再現しない" },
    { code: "DP_SIGN_APPROXIMATED", pattern: /^sign text approximated$/, message: "看板の文の一部を近似または省略した" },
    { code: "DP_CONTAINER_APPROXIMATED", pattern: /^container NBT approximated$/, message: "容器の中身の一部を近似または省略した", remedy: "JSON レポートの error で該当する項目を確認する" },
    { code: "DP_ENTITY_NBT_SELECTOR", pattern: /^entity NBT selector unsupported$/, message: "関数の行に未対応のエンティティ NBT セレクタがある。この行は実行時に失敗する" },
    { code: "DP_SELECTOR_ARGUMENT", pattern: /^selector argument unsupported$/, message: "関数の行の execute に、ランタイムが対応していないセレクタ引数がある。関数は同梱したが、この行は実行時に失敗する", remedy: "JSON レポートの error で該当する引数名を確認し、Java 側で別の引数に書き換える" },
    { code: "DP_BLOCK_TAG", pattern: /^block tag condition unsupported$/, message: "関数の行の execute if|unless block が、ランタイムが対応していないブロックタグ（#…）を指定している。関数は同梱したが、この行は実行時に失敗する", remedy: "JSON レポートの error で該当するタグを確認し、Java 側でタグの代わりに個々のブロックを調べる条件に書き換える" },
    { code: "DP_EXECUTE_STEP", pattern: /^execute step unsupported$/, message: "関数の行に、ランタイムが対応していない execute のサブコマンドがある。関数は同梱したが、この行は実行時に失敗する", remedy: "JSON レポートの error で該当するサブコマンドを確認する" },
    { code: "DP_ENTITY_NBT", pattern: /^entity NBT unsupported$/, message: "関数の行に、ランタイムが対応していないエンティティ NBT の条件・格納・操作がある。関数は同梱したが、この行は実行時に失敗する", remedy: "JSON レポートの error で該当する NBT パスを確認する" },
    { code: "DP_BLOCK_NBT", pattern: /^block NBT unsupported$/, message: "関数の行に、ランタイムが対応していないブロック NBT の読み書き・条件・格納がある。対応するのは容器の Items と lock、LOAD ストラクチャーブロックの name、データパックのルートテーブルを LootTable に設定する行だけ。関数は同梱したが、この行は実行時に失敗する", remedy: "JSON レポートの error で該当する NBT パス・アイテム・コンポーネントを確認する" },
    // error の文に当てる。当たらなければ reason で次の汎用の規則に落とす（runtimeCommandRule）。
    ...runtimeCommandRules("DP", "関数は同梱したが、この行は実行時に失敗する"),
    { code: "DP_RUNTIME_COMMAND", pattern: /^runtime command unsupported$/, message: "関数の行に、ランタイムだけが扱うコマンド（スコア、storage、schedule、進捗、ディスプレイ）の未対応の形がある。BE に任せるとランタイムの状態とずれるため任せない。関数は同梱したが、この行は実行時に失敗する", remedy: "JSON レポートの error で未対応の形を確認する" },
    { code: "DP_ITEM_COMMAND", pattern: /^item command unsupported$/, message: "関数のアイテム操作を再現できない", remedy: "JSON レポートで対象スロットやコンポーネントを確認する" },
    { code: "DP_ITEM_APPEARANCE", pattern: /^item appearance approximated$/, message: ITEM_APPEARANCE, remedy: ITEM_LOSS_REMEDY },
    { code: "DP_ITEM_EFFECT", pattern: /^item effect lost$/, message: ITEM_EFFECT, remedy: ITEM_LOSS_REMEDY },
    { code: "DP_CUSTOM_DIMENSION", pattern: /^custom dimension unsupported$/, message: "関数の行が、BE にないカスタムディメンションを execute in で指定している。関数は同梱したが、この行は実行時に失敗する", remedy: CUSTOM_DIMENSION_REMEDY },
    { code: "DP_CUSTOM_DIMENSION_CONDITION", pattern: /^custom dimension condition never matches$/, message: "関数の行が、BE にないカスタムディメンションにいるかを調べている。BE では if dimension は常に不成立、unless dimension は常に成立になる", remedy: CUSTOM_DIMENSION_REMEDY },
    { code: "DP_EXECUTE_TARGET", pattern: /^execute on target unsupported$/, message: `関数の行の ${CLICK_TARGET}`, remedy: CLICK_TARGET_REMEDY },
    { code: "DP_EXECUTE_ATTACKER", pattern: /^execute on attacker unsupported$/, message: `関数の行の ${CLICK_ATTACKER}`, remedy: CLICK_ATTACKER_REMEDY },
    { code: "DP_ITEM_CONDITION", pattern: /^item condition unsupported$/, message: "関数のアイテム条件を再現できない", remedy: "JSON レポートで未対応のアイテム条件を確認する" },
    { code: "DP_RECIPE_UNSUPPORTED", pattern: /^recipe unsupported$/, message: "データパックのレシピを BE に変換できない。BE ではこのレシピで作れない（素のアイテムへの置き換えもしない）", remedy: "JSON レポートの理由を見て、Java 側で材料や結果を対応範囲の形にするか、作るアイテムを別の手段（give、loot、村人の取引など）で渡す" },
    { code: "DP_RECIPE_OVERLAP_UNCHECKED", pattern: /^recipe overlap unchecked$/, message: "レシピは変換したが、同じ材料のバニラのレシピがあるかを確認していない。重なると別の結果になり得る", remedy: "npm run setup:converter を実行してから変換し直す" },
    { code: "DP_RECIPE_REWARD", pattern: /^advancement recipe reward unsupported$/, message: "進捗の報酬によるレシピの解放は、BE では行わない。未解放のレシピを作れない設定（limited_crafting）のマップでは作れないままになる", remedy: "Java 側で、進捗の報酬の関数から recipe give を実行する" },
    ...recipeRules("DP"), // error の文に当てる（recipeRule）
    { code: "DP_NATIVE_UNSUPPORTED", pattern: /^native rewrite unsupported$/, message: "関数の行を BE のコマンドに書き換えられない。関数は同梱したが、この行は実行時に失敗する" },
    { code: "DP_REWRITE_CHANGED", pattern: /^native rewrite changed$/, message: "関数の行を BE のコマンドに書き換えたが、意味や見た目が変わり得る" },
    { code: "DP_NATIVE_VERSION_CONFLICT", pattern: /^native rewrite differs across grammar versions$/, message: "同じ関数の行が、パックの版ごとに違う BE のコマンドになるため委譲しない。関数は同梱したが、この行は実行時に失敗する" },
    { code: "DP_MACRO_ARGUMENT_TYPE", pattern: /^macro argument type (\S+) is unsupported or requires an ID mapping/, summary: "マクロの値が入る引数の型が、ID の対応表での変換を必要とするか未対応", message: (m) => `マクロの値が入る引数の型（${m[1]}）は、値を ID の対応表で変換する必要があるか未対応` },
    versionUpgrade,
    { code: "DP_UNSUPPORTED", pattern: JAPANESE, message: "関数の行を変換できず、この関数を同梱していない" },
  ],
  entity: [
    { code: "ENTITY_PASSENGER", pattern: /^乗客の再配置は未対応$/, message: "乗り物に乗ったエンティティは再配置しない" },
    { code: "ENTITY_DIMENSION", pattern: /^カスタムディメンション/, message: "カスタムディメンションのエンティティは再配置しない" },
    { code: "ENTITY_DISPLAY_UNREADABLE", pattern: /^表示エンティティの NBT/, message: "表示エンティティの保存値を読み取れない、または大きすぎるため再配置しない" },
    { code: "ENTITY_DISPLAY_APPEARANCE", pattern: /^表示エンティティの見た目/, message: "表示エンティティは位置・タグ・NBT を保持し、対応する見た目を近似する" },
    { code: "ENTITY_DISPLAY_FIELD", pattern: /^表示エンティティでは保存値の復元は未対応$/, message: "表示エンティティのこの保存値は再現しない" },
    { code: "ENTITY_DISPLAY_ITEM", pattern: /^1\.20\.5 より前のアイテム NBT/, message: "表示エンティティの旧形式のアイテムを components に変換しない" },
    { code: "ENTITY_JAVA_ONLY", pattern: /^Java 専用/, message: "Java 専用のエンティティで、BE に同じものがない" },
    { code: "ENTITY_UNSUMMONABLE", pattern: /^BE で召喚できない種類 /, message: "BE では召喚できない種類で、再配置しない" },
    { code: "ENTITY_NO_BEDROCK_TYPE", pattern: /^BE に対応する種類がない /, message: "BE に対応する種類がなく、再配置しない" },
    { code: "ENTITY_SPECIAL_TYPE", pattern: /^種類専用の再配置が必要$/, message: "この種類は専用の再配置が必要で、まだ再配置しない" },
    { code: "ENTITY_CHUNKER_FRAME_FIELD", pattern: /^Chunker の額縁変換では/, message: "Chunker は額縁を BE のブロックへ変換し、この保存値は引き継がない" },
    { code: "ENTITY_CHUNKER_TAGS", pattern: /^Chunker に渡した額縁・絵画のタグ/, message: "保存された額縁・絵画のタグは BE に移らず、tag= で選ぶコマンドの対象にならない" },
    { code: "ENTITY_CHUNKER_PAINTING_NAME", pattern: /^Chunker に渡した絵画の名前/, message: "保存された絵画の名前（CustomName）は BE に移らない" },
    { code: "ENTITY_NO_POSITION", pattern: /^位置を読み取れない$/, message: "保存データから位置を読み取れない" },
    { code: "ENTITY_DUPLICATE_UUID", pattern: /^同じ UUID/, message: "同じ UUID のエンティティが複数保存されている", remedy: "Java 側で重複したエンティティを 1 体にする" },
    { code: "ENTITY_NAME", pattern: /^(旧版の名前|名前の|翻訳・スコア等の動的テキスト|テキストの|score の対象)/, message: "名前（CustomName）の一部を再現できない" },
    { code: "ENTITY_TAG", pattern: /^空または長すぎるタグ/, message: "空または 256 文字以上のタグを省いた" },
    { code: "ENTITY_INVISIBLE", pattern: /^この種類の透明化は未対応$/, message: "この種類の透明化（Invisible）は再現しない" },
    { code: "ENTITY_VILLAGER", pattern: /^(職業に対応する|取引レベル|.+ の服装を)/, message: "村人の職業・レベル・服装の一部を再現しない" },
    { code: "ENTITY_EQUIPMENT", pattern: /のスロットまたはデータ値は未対応$|アイテム ID がない$|の追加データを省略$|^equipment: expected a compound$/, message: "装備の一部（スロット、アイテム ID、データ値、追加データ）を再現しない" },
    ...initialStateRules,
    { code: "ENTITY_SCALE", pattern: /^大きさ（scale 属性）の復元は未対応/, message: "保存された大きさ（scale 属性）を引き継がず、BE の標準の大きさで再配置する" },
    { code: "ENTITY_LOOT_TABLE", pattern: /^中身のルートテーブルの復元は未対応/, message: "チェスト付きトロッコなどの中身のルートテーブル（LootTable）を引き継がず、開けたときに入るはずの中身は入らない" },
    { code: "ENTITY_CUSHION", pattern: /^クッションの(?:色|設置座標)の復元は未対応/, message: "クッションの色（color）・設置座標（block_pos）を引き継がない" },
    { code: "ENTITY_BOAT_TYPE", pattern: /^ボートの木材の復元は未対応/, message: "ボートの木材の種類（Type）を引き継がず、BE の既定のボートで再配置する" },
    { code: "ENTITY_FIELD_NOT_RESTORED", pattern: /^保存値の復元は未対応$/, message: "この保存値は再現しない" },
    { code: "ENTITY_FIELD", pattern: JAPANESE, message: "エンティティの属性の一部を再現しない" },
  ],
  score: [
    { code: "SCORE_DISPLAY", pattern: /表示名|表示スロット/, message: "保存されたスコア表示の一部を再現しない" },
    { code: "SCORE_ENTITY_CHUNKER", pattern: /^Chunker に渡した額縁・絵画のスコア/, message: "保存された額縁・絵画が持つスコアは、地形変換器が変換した BE の額縁・絵画に結び付けられず、移さない" },
    { code: "SCORE_ENTITY_MISSING", pattern: /^UUID に対応する再配置対象がない$/, message: "スコアを持つエンティティを再配置しないため、このスコアは移さない" },
  ],
  forceload: [
    { code: "FORCELOAD_CUSTOM_DIMENSION", pattern: /^custom_dimension$/, message: "カスタムディメンションのため常時読み込みを復元できない" },
    { code: "FORCELOAD_CAPACITY", pattern: /^capacity$/, message: `BE の領域上限（${SAVED_FORCELOAD_LIMITS.areas} 領域、1 領域 ${SAVED_FORCELOAD_LIMITS.areaChunks} チャンク、合計 ${SAVED_FORCELOAD_LIMITS.totalChunks} チャンク）の範囲内にまとめられず、常時読み込みを復元できない` },
    { code: "FORCELOAD_UNREADABLE", pattern: /./, message: "保存済み forceload を読み取れない" },
  ],
  storage: [
    { code: "STORAGE_UNREADABLE", pattern: /./, message: "storage を読み取れない、または初期化パックに入れられない" },
  ],
  sign: [
    { code: "SIGN_CLICK_DISABLED", pattern: /^allow_op_features のない看板/, message: "Java でも実行されない看板のクリック命令は登録していない", remedy: "不要" },
    { code: "SIGN_CLICK_PERMISSION", pattern: /権限レベル2を超える命令/, message: "Java でも権限不足で失敗する看板のクリック命令は登録していない", remedy: "不要" },
    { code: "SIGN_CLICK_ACTION", pattern: /クリック \S+ は再現できない$/, message: "コマンド実行以外の看板のクリック操作は BE で再現しない" },
    { code: "SIGN_CLICK_GRAMMAR", pattern: /文法がない/, message: "ワールドの版のコマンド文法がなく、看板のクリック命令を変換していない" },
    { code: "SIGN_CLICK_FACING", pattern: /向き/, message: "看板の向きまたは BE のブロックを特定できず、クリック命令を登録していない" },
    { code: "SIGN_CLICK_COMMAND", pattern: /クリック命令/, message: "看板のクリック命令の一部を BE で実行できない" },
  ],
};

/** 理由に警告コードと日本語の文を付ける。どの規則にも当たらなければ undefined。 */
export function classifyReason(area: WarningArea, reason: string): { code: string; message: string; remedy: string } | undefined {
  for (const rule of RULES[area]) {
    const match = rule.pattern.exec(reason);
    if (!match) continue;
    return { code: rule.code, message: typeof rule.message === "string" ? rule.message : rule.message(match), remedy: rule.remedy ?? UNDECIDED };
  }
  return undefined;
}

const FUNCTION_DIRECTORY = /^(tags\/)?functions?$/;
const fmt = (n: number): string => Number.isInteger(n) ? String(n) : n.toFixed(2);
export const reportSite = (dimension: string, pos: readonly number[]): string => `${dimension} (${pos.map(fmt).join(", ")})`;

const rewriteTargetLabel = (target: PartTarget): string => target.kind === "function" ? `${target.pack} の ${target.functions.join("、")}`
  : target.kind === "chain" ? reportSite(target.dimension, target.head) : `${target.pack} の ${target.paths.join("、")}（無効化）`;

/** design.md 5.5 の静的な警告（#371）のコードと対処 */
export const HAZARD_RULES: Record<HazardKind, { code: string; severity: WarningSeverity; message: string; remedy: string }> = {
  runtime_success_read: {
    code: "CHAIN_SUCCESS_READ", severity: "action",
    message: "ランタイムに回したチェーンの成否を、比較器やチェーンの外の条件付きブロックが読む",
    remedy: "Java 側で、成否をスコアなどに記録し、比較器や条件付きブロックの代わりにその値を読む",
  },
  runtime_native_state: {
    code: "CHAIN_SHARED_STATE", severity: "caution",
    message: "実行フェーズ（BE コマンド・即時ランタイム・tick の最後のランタイム）が異なるチェーンが同じ状態を読み書きし、同じ tick に動くと前後関係が変わり得る",
    remedy: "Java 側で、同じ状態を読み書きするチェーンを 1 本にまとめる",
  },
  repeat_chunk_state: {
    code: "CHAIN_REPEAT_CHUNK_ORDER", severity: "caution",
    message: "別々のチャンクにあるリピートチェーンが同じ状態を読み書きし、同じ tick の中の実行順が定まらない",
    remedy: "Java 側で、同じ状態を読み書きするリピートチェーンを 1 本にまとめる",
  },
  command_block_write: {
    code: "CMD_WRITES_COMMAND_BLOCK", severity: "caution",
    message: "コマンドブロックを書き換える・置く・複製するコマンドで、変換後のコマンドブロックと食い違い得る",
    remedy: "Java 側で、コマンドブロックを書き換えずに、スコアやタグで動作を切り替える",
  },
  input_order: {
    code: "CHAIN_INPUT_ORDER", severity: "caution",
    message: "同じボタン・レバー・感圧板で同じ tick に起動するチェーンの、Java の実行順（隣接更新の順）を BE で再現できない。BE のコマンドブロックの実行順は揺れる",
    remedy: "Java 側で、同じ入力で動くインパルスを 1 つにまとめ、チェーンで順に実行する",
  },
};

const hazardSite = (s: HazardSite): string => [
  s.dimension && s.pos ? reportSite(s.dimension, s.pos) : undefined,
  s.function ? `関数 ${s.function}` : undefined,
].filter(Boolean).join(" の ");

/** 警告の「どこが」。関係する箇所は数が多くなり得るので 3 箇所まで書く。 */
function hazardWhere(h: ChainHazard): string {
  const related = h.related ?? [];
  const shown = related.slice(0, 3).map(hazardSite).join("、");
  const more = related.length > 3 ? ` ほか ${related.length - 3} 箇所` : "";
  return `${hazardSite(h.at)}${h.state ? `（${h.state}）` : ""}${related.length ? `／関係: ${shown}${more}` : ""}`;
}

/** 置かれたアイテムの「どこが」。容器の種類、スロット、入れ子の外側の容器アイテム */
function itemWhere({ dimension, pos, container, slots, within }: PlacedItemIssue): string {
  const slot = slots ? ` スロット ${slots.join("・")}` : "";
  return `${reportSite(dimension, pos)} の ${container}${slot}${within ? ` の ${within.join(" の ")} の中` : ""}`;
}

/** 召喚の NBT のキーの省略・近似。チェーンをランタイムで実行しても残る差なので注意として出す */
const SUMMON_NBT_KEY = /^summon NBT (未対応|近似)キー:/;
/** core の rewriteVolume の警告（#580） */
const VOLUME_TOUCH = /^Java は選択箱（dx・dy・dz）の面に接するだけのエンティティを選ばないが、BE は選ぶ/;
const VOLUME_TOUCH_RULE = {
  code: "CMD_SELECTOR_VOLUME_TOUCH",
  message: "範囲（dx・dy・dz）の選択箱の面にちょうど接するエンティティ（壁に押し付けたプレイヤーなど）を、BE では選ぶ。幅 1 の x・z 軸と distance との併用では、箱を縮めて Java に合わせられない",
  remedy: "接するだけの位置で選ばれて困る場合は、Java 側で dx・dz を 1 以上にするか、境界を壁の面からずらす",
};
/** 同じ差がデータパックの関数の行にあるとき（#835） */
const DP_VOLUME_TOUCH_RULE = { ...VOLUME_TOUCH_RULE, code: "DP_SELECTOR_VOLUME_TOUCH" };
/** 表示エンティティの見た目の近似・未実装。召喚をランタイムで実行しても残る差なので注意として出す（#714） */
const DISPLAY_APPEARANCE = /^display: /;
/** ランタイムで動かしても残るアイテムの差（#895） */
const ITEM_APPEARANCE_NOTE = /^アイテムの見た目: /, ITEM_EFFECT_NOTE = /^アイテムの効果: /;

const CMD_INVALID: FixedRule = { code: "CMD_INVALID", message: "ワールドの版の Java コマンドとして読めない", remedy: "Java 側でこのコマンドが動くか確かめる" };
const CMD_REWRITE_CHANGED: FixedRule = { code: "CMD_REWRITE_CHANGED", message: "BE のコマンドに書き換えたが、意味や見た目が変わり得る" };
const CMD_DISPLAY_MODEL: FixedRule = { code: "CMD_DISPLAY_MODEL", message: "表示モデルの描画に近似または省略がある" };
const CHAIN_BLOCK_SKIPPED: FixedRule = {
  code: "CHAIN_BLOCK_SKIPPED",
  message: "チェーンのこのコマンドブロックはランタイム・BE のどちらでも実行できず、BE では失敗したものとして扱う。チェーンの残りのブロックは実行する",
};
/** 省いたブロックの理由が作者に説明できる形なら、汎用文に理由と対処を足す（#838） */
function skippedBlockRule(reason: string): FixedRule {
  const cause = /^unsupported (?:(?:runtime command|block NBT): |execute on )/.test(reason) ? classifyReason("chain", reason) : undefined;
  return cause ? { ...CHAIN_BLOCK_SKIPPED, message: `${CHAIN_BLOCK_SKIPPED.message}。理由: ${cause.message}`, remedy: cause.remedy } : CHAIN_BLOCK_SKIPPED;
}
/** ランタイム専用コマンドの未対応は、reason が共通なので error の文で分ける。知らない error は undefined で、reason の汎用文になる（#838） */
const runtimeCommandRule = (error = ""): FixedRule | undefined => error.startsWith("unsupported runtime command: ") ? classifyReason("datapack", error) : undefined;
const recipeRule = (error = ""): FixedRule | undefined => /^recipe /.test(error) ? classifyReason("datapack", error) : undefined;
const functionDirectoryRule = (dir: string): FixedRule => ({ code: "DP_FUNCTION_DIRECTORY", message: `パックの版では読まれないディレクトリ名（${dir}）の関数・タグは同梱していない`, remedy: "Java 側で、パックの版に合うディレクトリ名（1.21 以降は function、それより前は functions）か確かめる" });
const omittedRule = (dir: string): FixedRule => ({ code: "DP_OMITTED", message: `${dir} は移植の対象外で、BE ワールドに入れていない` });
const SCORE_TRIGGER_INPUT: FixedRule = {
  code: "SCORE_TRIGGER_INPUT", message: TRIGGER_GUIDE,
  remedy: "マップ内の案内（看板・本・tellraw など）が /trigger を示す場合は、配布ページなどで BE では /je2be:trigger と入力するよう案内する",
};
/** 保存済みの目的変数の、再現しない設定（#855）。コマンドで追加する目的変数は RUNTIME_COMMAND_FORMS の SCORE_CRITERION・SCORE_DISPLAY */
const SCORE_OBJECTIVE_RULES: Record<UnsupportedObjective["kind"], FixedRule & { severity: WarningSeverity }> = {
  criterion: {
    code: "SCORE_CRITERION_UNSUPPORTED", severity: "action",
    message: "scoreboard.dat に保存された目的変数の判定基準（health や統計など）に、ランタイムが対応していない。目的変数と保存された値は移すが dummy と同じ扱いになり、ゲーム中の出来事では値が変わらない",
    remedy: "Java 側で、判定基準を dummy にしてコマンドで値を更新する形にできるか確かめる",
  },
  render_type: {
    code: "SCORE_RENDER_TYPE_UNSUPPORTED", severity: "caution",
    message: "scoreboard.dat に保存された目的変数の描画の種類（ハート表示）は BE のスコアボードで再現できず、数値で表示する。スコアの値には影響しない",
    remedy: "数値の表示で困る場合は、Java 側で、見せたい文字を tellraw や title などスコアボード以外で表示する",
  },
};
const SCORE_TEAM_UNSUPPORTED: FixedRule = {
  code: "SCORE_TEAM_UNSUPPORTED",
  message: "scoreboard.dat に保存されたチームは BE ワールドに移していない。メンバーの所属と、味方への攻撃・色・名札・衝突・接頭辞などの設定は失われる",
};
const WORLD_DIFFICULTY_LOCK_UNSUPPORTED: FixedRule = {
  code: "WORLD_DIFFICULTY_LOCK_UNSUPPORTED",
  message: "Java の難易度ロックを BE で再現できないため、変換後は難易度を変更できる",
};
const WORLD_BORDER_UNSUPPORTED: FixedRule = {
  code: "WORLD_BORDER_UNSUPPORTED",
  message: "Java のワールドボーダーを BE で再現できないため、行動範囲の制限と、境界の外で受けるダメージがなくなる",
  remedy: "プレイヤーが範囲の外に出ると困る場合は、Java 側で、境界の位置をバリアブロックなどの壁で囲む",
};
const WORLD_CUSTOM_DIMENSION: FixedRule = {
  code: "WORLD_CUSTOM_DIMENSION",
  message: "BE にないカスタムディメンションのため、地形・ブロック・エンティティを BE ワールドに移していない",
  remedy: CUSTOM_DIMENSION_REMEDY,
};
const WORLD_RESOURCE_PACK: FixedRule = {
  code: "WORLD_RESOURCE_PACK",
  message: "ワールドに同梱された Java のリソースパックは BE ワールドに入れていない。独自のテクスチャ・モデル・フォント・音などは BE では表示・再生されない",
};
const WORLD_GENERATED_STRUCTURES: FixedRule = {
  code: "WORLD_GENERATED_STRUCTURES",
  message: "ワールドの generated/ に保存された構造物ファイルは BE ワールドに入れていない。この場所のファイルを読み込む仕掛けは、BE では構造物を置けない",
  remedy: "仕掛けで使う構造物は、Java 側であらかじめワールドに設置しておき、読み込みの代わりに clone で複製する。使っていないファイルなら対処は不要",
};
const GENERATED_STRUCTURE_RULES = {
  collision: {
    code: "WORLD_STRUCTURE_COLLISION",
    message: "構造物の ID または出力先が重複している。採用したファイルは詳細に記載する",
    remedy: "両方を使う場合は一方の ID を変更し、そのファイルを読む仕掛けの参照先も変更する",
  },
  partial: {
    code: "WORLD_STRUCTURE_PARTIAL",
    message: "構造物に未変換の要素がある。変換できたブロック状態を同梱した",
  },
  skipped: {
    code: "WORLD_STRUCTURE_SKIPPED",
    message: "構造物を変換できなかった。詳細に記載したファイルと理由を確認する",
  },
} satisfies Record<NonNullable<ConvertReport["generatedStructureIssues"]>[number]["kind"], FixedRule>;
const LOAD_BLOCK_RULES: Record<LoadBlockIssue["kind"], FixedRule & { severity: WarningSeverity }> = {
  template: {
    code: "LOAD_TEMPLATE_UNAVAILABLE", severity: "action",
    message: "LOAD ストラクチャーブロックで読み込める構造物のうち、変換後のワールドにないものがある。この ID を読み込んでも何も置かれない",
    remedy: "詳細の理由を確認し、構造物を保存し直すか、仕掛けが使う ID を変換できた構造物に変える。使っていない構造物なら対処は不要",
  },
  settings: {
    code: "LOAD_BLOCK_UNSUPPORTED", severity: "action",
    message: "LOAD ストラクチャーブロックの設定をランタイムで再現できない。BE のストラクチャーブロックのまま残し、名前の読み書きと同じ tick 内の赤石の入り切りには反応しない",
    remedy: "Java 側で整合性（integrity）を 1.0 にする",
  },
  trigger: {
    code: "LOAD_TRIGGER_UNSUPPORTED", severity: "action",
    message: "LOAD ストラクチャーブロックを赤石で起動し得るコマンドブロックを、ランタイムで実行できない。同じ tick に赤石を消すと構造物が読み込まれず、消さない場合も数 tick 遅れる",
    remedy: "JSON レポートの reason を確認し、赤石を置く命令と消す命令をデータパックの関数に移す",
  },
};
/** 置かれたアイテムの警告（容器・書見台 #842、額縁 #852）。何が失われるかは Chunker 1.21.0 と BDS の実測による */
const ITEM_RULES: Record<PlacedItemIssueKind, FixedRule & { severity: WarningSeverity }> = {
  emptied: {
    code: "ITEM_CONTAINER_EMPTIED", severity: "action",
    message: "このアイテムの can_break・can_place_on の書き方を地形変換器が読めず、同じ容器の中身がすべて失われる（1.21.4 以前は 1 つの条件に複数のブロック、1.21.5 以降は複数の条件）",
    remedy: "Java 側で、1.21.4 以前なら条件を 1 ブロックずつに分け、1.21.5 以降なら条件を 1 つにまとめて blocks に並べる（1.21.5 以降は、容器の中身は残るが破壊・設置の許可は失われる）",
  },
  frame_lost: {
    code: "ITEM_FRAME_LOST", severity: "action",
    message: "額縁の中のアイテムの can_break・can_place_on の書き方を地形変換器が読めず、額縁ごと失われる（1.21.4 以前は 1 つの条件に複数のブロック、1.21.5 以降は複数の条件）",
    remedy: "Java 側で、1.21.4 以前なら条件を 1 ブロックずつに分け、1.21.5 以降なら条件を 1 つにまとめて blocks に並べる。飾るだけのアイテムなら、この成分を外す",
  },
  custom_data: {
    code: "ITEM_CUSTOM_DATA_LOST", severity: "action",
    message: "置かれたアイテムの独自データ（custom_data・custom_model_data・旧 tag の独自キー）は BE に移らず、このデータを調べるコマンドの条件に一致しない",
  },
  book_click: {
    code: "ITEM_BOOK_CLICK_LOST", severity: "action",
    message: "置かれた本の文のクリック操作は BE で動かない（文は残る）",
    remedy: "Java 側で、本のクリックの代わりに、ボタンやコマンドを実行する看板を使う",
  },
  adventure: {
    code: "ITEM_ADVENTURE_LOST", severity: "action",
    message: "置かれたアイテムの can_break・can_place_on の全部または一部が失われ、アドベンチャーモードで Java と同じブロックを壊す・置くことができない",
  },
  text: {
    code: "ITEM_TEXT_CHANGED", severity: "caution",
    message: "置かれたアイテムの名前・説明・本の文のうち、固定の文字と 16 色・太字などの書式以外は移らない（翻訳はキーがそのまま表示され、キー割り当て・スコア・セレクタ・NBT は空になる）",
  },
  dropped: { code: "ITEM_DATA_LOST", severity: "caution", message: "置かれたアイテムのこのデータは BE に移らない" },
  unverified: { code: "ITEM_DATA_UNVERIFIED", severity: "caution", message: "置かれたアイテムのこのデータが BE に移るかは確認していない" },
};
const ITEM_CONTAINER_LOCK: FixedRule = {
  code: "ITEM_CONTAINER_LOCK_UNSUPPORTED",
  message: "容器の鍵（lock）の条件を BE で調べられない。容器は鍵なしで置かれ、誰でも開けられる",
  remedy: "Java 側で、鍵の条件をアイテムの ID（items）・名前（custom_name）・custom_data のどれかにする",
};
/** 初期ゲームルールの警告文はルールごとに initial-game-rules.ts が作る。ここは一覧に載せる要約。 */
const GAME_RULE_SUMMARIES: Record<NonNullable<ConvertReport["gameRules"]>["issues"][number]["code"], string> = {
  GAME_RULE_UNSUPPORTED: "BE に対応するゲームルールがなく、Java の既定値から変えた設定を移していない",
  GAME_RULE_UNKNOWN: "知らないゲームルールで、BE での対応と Java の既定値を確認できていない",
  GAME_RULE_INVALID_VALUE: "保存値をこのゲームルールの値として読み取れない",
  GAME_RULE_OUT_OF_RANGE: "保存値が BE で設定できる範囲の外にある",
};

const TIER3_REJECTED: FixedRule = {
  code: "TIER3_REWRITE_REJECTED",
  message: "Tier3 の書き直しを取り込めなかった",
  remedy: "採用結果にある理由を確認し、必要なら元のワールドから書き直しを検証し直す",
};

export interface ReportCode { area: WarningArea; code: string; message: string; remedy: string }
/** 変換レポートに出し得る警告コードの一覧。docs/compatibility/warnings.md の元（#744）。同じコードで文が違えば別の行にする。 */
export function reportCodes(): ReportCode[] {
  const codes: ReportCode[] = [];
  const add = (area: WarningArea, { code, message, remedy = UNDECIDED }: FixedRule) => {
    if (!codes.some(c => c.area === area && c.code === code && c.message === message)) codes.push({ area, code, message, remedy });
  };
  for (const [area, rules] of Object.entries(RULES) as [WarningArea, Rule[]][]) for (const rule of rules) {
    add(area, { code: rule.code, message: "summary" in rule ? rule.summary : rule.message, ...(rule.remedy === undefined ? {} : { remedy: rule.remedy }) });
  }
  for (const rule of [CMD_INVALID, CMD_REWRITE_CHANGED, VOLUME_TOUCH_RULE, CMD_DISPLAY_MODEL, HAZARD_RULES.command_block_write]) add("command_block", rule);
  for (const reason of [undefined, deferredSuccess, deferredNbt, deferredMacro, deferredReward, sharedStatePrefix, ""]) {
    add("chain", { ...runtimeRule({ ...(reason === undefined ? {} : { deferred: true }), reason: reason ?? "" }), remedy: "不要" });
  }
  for (const [kind, rule] of Object.entries(HAZARD_RULES)) if (kind !== "command_block_write") add("chain", rule);
  add("chain", CHAIN_BLOCK_SKIPPED);
  for (const rule of [functionDirectoryRule("<ディレクトリ>"), omittedRule("<ディレクトリ>"), CMD_DISPLAY_MODEL, DP_VOLUME_TOUCH_RULE]) add("datapack", rule);
  for (const { severity: _severity, ...rule } of Object.values(SCORE_OBJECTIVE_RULES)) add("score", rule);
  for (const rule of [SCORE_TRIGGER_INPUT, SCORE_TEAM_UNSUPPORTED]) add("score", rule);
  for (const [code, message] of Object.entries(GAME_RULE_SUMMARIES)) add("game_rule", { code, message });
  for (const { severity: _severity, ...rule } of Object.values(ITEM_RULES)) add("item", rule);
  add("item", ITEM_CONTAINER_LOCK);
  for (const { severity: _severity, ...rule } of Object.values(LOAD_BLOCK_RULES)) add("world_file", rule);
  for (const rule of [WORLD_DIFFICULTY_LOCK_UNSUPPORTED, WORLD_BORDER_UNSUPPORTED]) add("world_setting", rule);
  add("dimension", WORLD_CUSTOM_DIMENSION);
  for (const rule of [WORLD_RESOURCE_PACK, WORLD_GENERATED_STRUCTURES, ...Object.values(GENERATED_STRUCTURE_RULES)]) add("world_file", rule);
  add("rewrite", TIER3_REJECTED);
  return codes;
}

/** ConvertReport の全項目を警告の一覧にする。 */
export function collectWarnings(report: ConvertReport): ReportWarning[] {
  const warnings: ReportWarning[] = [];
  const add = (area: WarningArea, severity: WarningSeverity, where: string, reason: string, what?: string, fixed?: FixedRule) => {
    const classified = fixed ? { remedy: UNDECIDED, ...fixed } : classifyReason(area, reason);
    // 情報は処理の記録で、作者が直すものではない。
    if (classified && severity === "info") classified.remedy = "不要";
    warnings.push({
      code: classified?.code ?? "UNCLASSIFIED", severity, area, where,
      ...(what === undefined ? {} : { what }),
      message: classified?.message ?? "分類していない理由（変換器の不具合として報告してください）",
      remedy: classified?.remedy ?? UNDECIDED,
      ...(reason ? { detail: reason } : {}),
    });
  };
  const commands = report.commands;
  if (commands) {
    const runtimeBlocks = new Set<string>();
    for (const chain of commands.chains) if (chain.status === "runtime") for (const pos of chain.blocks) runtimeBlocks.add(reportSite(chain.head.dimension, pos));
    for (const block of commands.commandBlocks) {
      const where = reportSite(block.dimension, block.pos);
      // チェーンごとランタイムで動くブロックでは、BE コマンドへの書き換えの結果を使わない。
      const runtime = runtimeBlocks.has(where);
      if (block.status === "invalid") {
        add("command_block", runtime ? "info" : "action", where, block.error ?? "", block.java, CMD_INVALID);
      }
      const signRuntime = runtime && block.issues.some(entry => entry.message === "看板の文の配置にはランタイムが必要");
      for (const issue of block.issues) {
        const severity = isAcceptedGameRule(issue.message) ? "caution" : ITEM_EFFECT_NOTE.test(issue.message) ? "action" : ITEM_APPEARANCE_NOTE.test(issue.message) || SUMMON_NBT_KEY.test(issue.message) || DISPLAY_APPEARANCE.test(issue.message) || RECIPE_TAKE.test(issue.message) ? "caution" : runtime && !signRuntime ? "info" : issue.severity === "warning" ? "caution" : runtime ? "info" : "action";
        if (issue.severity === "warning") add("command_block", severity, where, issue.message, block.java, VOLUME_TOUCH.test(issue.message) ? VOLUME_TOUCH_RULE : CMD_REWRITE_CHANGED);
        else add("command_block", severity, where, issue.message, block.java);
      }
    }
    const javaAt = new Map(commands.commandBlocks.map(block => [reportSite(block.dimension, block.pos), block.java]));
    for (const chain of commands.chains) {
      if (chain.status === "native") continue;
      const head = reportSite(chain.head.dimension, chain.head.pos);
      const at = chain.at ? reportSite(chain.at.dimension, chain.at.pos) : head;
      const where = (chain.blocks.length > 1 ? `${head} から ${chain.blocks.length} 個のチェーン` : head) + (at === head ? "" : `（該当: ${at}）`);
      if (chain.status === "runtime") add("chain", "info", where, chain.deferred ? chain.reason : "", javaAt.get(at), runtimeRule(chain));
      else add("chain", "action", where, chain.reason, javaAt.get(at));
      // 実行できないブロックだけを失敗させ、残りのブロックは動かす（#747）
      for (const open of chain.unresolved ?? []) {
        const block = reportSite(open.at.dimension, open.at.pos);
        add("chain", "action", `${head} から ${chain.blocks.length} 個のチェーン（該当: ${block}）`, open.reason, javaAt.get(block));
      }
      for (const skip of chain.skipped ?? []) {
        const block = reportSite(skip.at.dimension, skip.at.pos);
        add("chain", "action", `${head} から ${chain.blocks.length} 個のチェーン（該当: ${block}）`, skip.reason, javaAt.get(block), skippedBlockRule(skip.reason));
      }
    }
    for (const hazard of commands.hazards ?? []) {
      const rule = HAZARD_RULES[hazard.kind];
      add(hazard.kind === "command_block_write" ? "command_block" : "chain", rule.severity, hazardWhere(hazard), hazard.reason, hazard.at.command, rule);
    }
  }
  for (const sign of commands?.signs ?? []) {
    for (const issue of sign.issues) {
      const severity = /^allow_op_features|権限レベル2を超える/.test(issue) ? "info" : sign.status === "skipped" ? "action" : "caution";
      add("sign", severity, reportSite(sign.dimension, sign.pos), issue);
    }
  }
  for (const issue of [...report.placedItems?.issues ?? [], ...report.entities.frameItems?.issues ?? []]) {
    const { severity, ...rule } = ITEM_RULES[issue.kind];
    add("item", severity, itemWhere(issue), "", `${issue.item} の ${issue.fields.join("、")}`, rule);
  }
  for (const lock of commands?.containerLocks ?? []) {
    add("item", "action", `${reportSite(lock.dimension, lock.pos)} の ${lock.container}`, "", lock.reason, ITEM_CONTAINER_LOCK);
  }
  for (const issue of commands?.loadBlocks ?? []) {
    const { severity, ...rule } = LOAD_BLOCK_RULES[issue.kind];
    add("world_file", severity, issue.where, issue.reason, issue.subject, rule);
  }
  for (const d of report.displayCommands ?? []) add(d.area, "caution", d.where, d.reason, d.command, CMD_DISPLAY_MODEL);
  for (const d of report.datapacks.diagnostics) {
    const range = d.start !== undefined && d.end !== undefined ? `（${d.start + 1}〜${d.end} 文字目）` : "";
    add("datapack", ["sign text approximated", "container NBT approximated", "advancement trigger approximated", "advancement item components approximated", "score display approximated", "summon NBT approximated", "item appearance approximated", "custom dimension condition never matches", "game rule without effect", "native rewrite changed", "vanilla loot table override limited", "recipe overlap unchecked", "advancement recipe reward unsupported"].includes(d.reason) || RECIPE_TAKE.test(d.error ?? "") ? "caution" : "action", `${d.pack}${d.path ? ` ${d.path}` : ""}${range}`, d.reason, d.command,
      d.reason === "native rewrite changed" && VOLUME_TOUCH.test(d.error ?? "") ? DP_VOLUME_TOUCH_RULE
        : d.reason === "runtime command unsupported" ? runtimeCommandRule(d.error)
        : d.reason === "native rewrite unsupported" ? recipeRule(d.error) : undefined);
    if (d.error) warnings[warnings.length - 1]!.detail = d.error;
  }
  for (const dir of report.datapacks.omitted) {
    add("datapack", "caution", "有効なデータパック全体", "", `data/<名前空間>/${dir}/`, FUNCTION_DIRECTORY.test(dir)
      ? functionDirectoryRule(dir)
      : omittedRule(dir));
  }
  const entity = (e: ReportEntity): string => e.pos ? reportSite(e.dimension, [e.pos.x, e.pos.y, e.pos.z]) : `${e.dimension}（位置不明）`;
  const label = (e: ReportEntity, field?: string): string => `${e.type}${e.uuid ? `（UUID ${e.uuid}）` : ""}${field ? ` の ${field}` : ""}`;
  for (const e of report.entities.skipped) add("entity", "action", entity(e), e.reason, label(e));
  for (const e of report.entities.fields) add("entity", "caution", entity(e), e.reason, label(e, e.field));
  for (const s of report.scores.skipped) add("score", "caution", `スコア ${s.objective}`, s.reason, `参加者 ${s.participant}`);
  for (const { objective, kind, value } of report.scores.unsupported ?? []) {
    const { severity, ...rule } = SCORE_OBJECTIVE_RULES[kind];
    add("score", severity, `スコア ${objective}`, "", `${kind === "criterion" ? "判定基準" : "描画の種類"} ${value}`, rule);
  }
  for (const objective of report.scores.triggers ?? []) add("score", "caution", `スコア ${objective}`, "", `/trigger ${objective}`, SCORE_TRIGGER_INPUT);
  for (const team of report.scores.teams ?? []) {
    const what = [`メンバー ${team.members}`, ...Object.entries(team.options).map(([key, value]) => `${key}=${value}`)].join("、");
    add("score", "action", `チーム ${team.name}`, "", what, SCORE_TEAM_UNSUPPORTED);
  }
  const gameRules = report.gameRules;
  if (gameRules) for (const issue of gameRules.issues) {
    add("game_rule", issue.severity, gameRules.source, "", `${issue.name} = ${issue.value}`, {
      code: issue.code, message: issue.reason,
    });
  }
  if (report.difficultyLock) {
    add("world_setting", "caution", report.difficultyLock.source, "", "難易度ロック", WORLD_DIFFICULTY_LOCK_UNSUPPORTED);
  }
  for (const { dimension, source, size, centerX, centerZ, lerpTarget, lerpTime } of report.worldBorders ?? []) {
    const moving = lerpTime > 0 && lerpTarget !== size ? `、直径 ${lerpTarget} へ変化中` : "";
    add("world_setting", "action", source, "", `${dimension ?? "全ディメンション"} のワールドボーダー（直径 ${size}、中心 (${centerX}, ${centerZ})${moving}）`, WORLD_BORDER_UNSUPPORTED);
  }
  for (const s of report.storage.errors) add("storage", "action", `storage ${s.source}`, s.reason);
  for (const { dimension, regionFiles, entityFiles } of report.customDimensions ?? []) {
    add("dimension", "action", dimension, "", `地形の領域ファイル ${regionFiles} 個、エンティティの領域ファイル ${entityFiles} 個`, WORLD_CUSTOM_DIMENSION);
  }
  for (const { file, bytes } of report.resourcePacks ?? []) {
    add("world_file", "action", file, "", `同梱リソースパック（${bytes} バイト）`, WORLD_RESOURCE_PACK);
  }
  if (report.generatedStructureIssues === undefined) {
    for (const { directory, files } of report.generatedStructures ?? []) {
      add("world_file", "action", `${directory}/`, "", `構造物ファイル（.nbt）${files.length} 個`, WORLD_GENERATED_STRUCTURES);
    }
  }
  for (const {path, id, kind, reason} of report.generatedStructureIssues ?? []) {
    add("world_file", kind === "skipped" ? "action" : "caution", path, reason, id, GENERATED_STRUCTURE_RULES[kind]);
  }
  for (const {dimension, count, min, max, reason} of report.savedForceload?.omitted ?? []) {
    const where = `${dimension} のチャンク範囲 (${min.x}, ${min.z})〜(${max.x}, ${max.z})`;
    add("forceload", "action", where, reason, `保存済み forceload ${count} チャンク`);
  }
  for (const {dimension, file, reason} of report.savedForceload?.errors ?? []) {
    add("forceload", "action", dimension, reason, file);
  }
  for (const entry of report.rewrites ?? []) if (entry.status === "unsupported") {
    add("rewrite", "action", entry.id, entry.reason, undefined, TIER3_REJECTED);
  }
  return warnings;
}

type ReportEntity = ConvertReport["entities"]["skipped"][number];

export interface ReportContext {
  dataVersion?: number;
  /** 変換器の版（git のコミットなど） */
  converterVersion: string;
  /** 地形変換器（Chunker）の版 */
  chunkerVersion: string;
  /** ID 対応と既定状態の資材の Java の版 */
  mappingJavaVersion: string;
  mappingDataVersion?: number;
}

/** 実際に行った処理と、その結果から言える検査しなかった範囲。固定文にせず、変換結果から作る。 */
export function describeScope(report: ConvertReport, ctx: ReportContext): { processed: string[]; notChecked: string[] } {
  const processed: string[] = [];
  const notChecked: string[] = [];
  const c = report.commands;
  if (c) {
    const total = c.counts.rewritten + c.counts.unchanged + c.counts.unsupported + c.counts.invalid;
    const by = (s: string) => c.chains.filter(chain => chain.status === s).length;
    processed.push(`コマンドブロックのコマンド ${total} 個を確認した（BE の書き方に書き換え ${c.counts.rewritten}、そのまま ${c.counts.unchanged}、BE コマンド 1 個にできない ${c.counts.unsupported}、Java として読めない ${c.counts.invalid}）`);
    processed.push(`コマンドブロックのチェーン ${c.chains.length} 本を振り分けた（BE コマンドで実行 ${by("native")}、ランタイムで実行 ${by("runtime")}、未対応 ${by("unsupported")}）`);
    if (by("runtime")) notChecked.push("ランタイムで実行するチェーンの BE 上の動作");
  } else {
    notChecked.push("コマンドブロックのコマンド（書き換えを行っていない）");
  }
  processed.push(report.datapacks.functions || report.datapacks.diagnostics.length
    ? `データパックの関数 ${report.datapacks.functions} 個をランタイムパックに同梱した`
    : "有効なデータパックの関数はなかった");
  const omitted = report.datapacks.omitted.filter(dir => !FUNCTION_DIRECTORY.test(dir));
  if (omitted.length) notChecked.push(`データパックの関数・関数タグ以外の内容（${omitted.join("、")}）`);
  processed.push(`エンティティ ${report.entities.scheduled} 体を BE の初回読み込み時に再配置する（省いたもの ${report.entities.skipped.length} 体）`);
  if (report.entities.scheduled) notChecked.push("エンティティの再配置の成否（失敗はワールドのコンテンツログに出る）");
  if (report.entities.chunker) {
    processed.push(`額縁・光る額縁・絵画の計 ${report.entities.chunker} 体を地形変換器 Chunker に渡した`);
    const frames = report.entities.frameItems;
    if (frames) processed.push(`額縁 ${frames.containers} 個の中身のアイテムのデータを調べた（失われる・変わる・未確認の指摘 ${frames.issues.length} 件）`);
    notChecked.push("Chunker に渡した額縁・絵画の位置・向き・絵柄など、個々の変換結果");
  }
  if (report.savedForceload?.scheduled) {
    processed.push(`保存済み forceload の ${report.savedForceload.scheduled} チャンクを ${report.savedForceload.areas} 領域として初期化パックに入れた`);
    notChecked.push("保存済み forceload 領域の起動時の作成結果（失敗はワールドのコンテンツログに出る）");
  }
  processed.push(`スコアの目的 ${report.scores.objectives} 個・値 ${report.scores.participants} 件と storage ${report.storage.entries} 件を初期化パックに入れた`);
  processed.push("出力ワールドでコマンドとコマンドブロックを有効にした。Beta APIs などの実験設定は変更していない");
  if (report.gameRules) {
    processed.push(`Java の保存済みゲームルールを読み、${report.gameRules.applied} 件を BE の level.dat に反映した`);
    for (const { name, value, reason } of report.gameRules.covered) processed.push(`ゲームルール ${name} = ${value}：BE に対応する設定はないが、同じ動作になる（${reason}）`);
  }
  const triggers = report.scores.triggers ?? [];
  if (triggers.length) processed.push(`trigger の目的変数 ${triggers.length} 個（${triggers.join("、")}）を、BE ではプレイヤーが /je2be:trigger で入力できるようにした`);
  notChecked.push(c
    ? "関数どうしの状態の依存と、ブロック・エンティティを介したチェーンどうしの依存（チェーンどうしはスコア・タグ・storage だけを調べた）"
    : "チェーンどうし・関数どうしの状態の依存（実行順の前後関係）");
  if (c?.signs?.length) processed.push(`クリック命令のある看板 ${c.signs.length} 個を確認した（BE で登録 ${c.signs.filter(s => s.status === "registered").length}）`);
  const items = report.placedItems;
  if (items?.items) processed.push(`容器・書見台 ${items.containers} 個に置かれたアイテム ${items.items} 個のデータを調べた（失われる・変わる・未確認の指摘 ${items.issues.length} 件）`);
  notChecked.push(items
    ? "ストラクチャーなど、コマンドブロック・看板・置かれた本以外に書かれたコマンドやテキスト"
    : "本・ストラクチャーなど、コマンドブロックと看板以外に書かれたコマンドやテキスト");
  notChecked.push("入力の Java リソースパック（移植していない）");
  notChecked.push("ブロック・アイテムなど地形の変換結果（地形変換器 Chunker に任せている）");
  if (ctx.dataVersion !== ctx.mappingDataVersion) notChecked.push(`Java ${ctx.mappingJavaVersion} と異なる版のブロック・アイテムの差（ID の対応表は Java ${ctx.mappingJavaVersion} のもの）`);
  return { processed, notChecked };
}

const SEVERITY: Record<WarningSeverity, string> = { action: "要対応", caution: "注意", info: "情報" };
export const WARNING_AREAS: Record<WarningArea, string> = {
  command_block: "コマンドブロック", chain: "コマンドブロックのチェーン", datapack: "データパック", entity: "エンティティ", score: "スコア", storage: "storage", sign: "看板", item: "置かれたアイテム", game_rule: "初期ゲームルール",
  world_setting: "初期ワールド設定", forceload: "保存済み forceload", dimension: "ディメンション", world_file: "ワールド同梱ファイル", rewrite: "Tier3 の書き直し",
};

/** Markdown の表のセルに入れる。入力由来の文字列はコードとして出し、表を壊す文字を逃がす。 */
const flat = (text: string): string => text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
const cell = (text: string): string => flat(text).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const code = (text: string): string => { const body = flat(text); return body.includes("`") ? `\`\` ${body} \`\`` : `\`${body}\``; };

/** 対処の区分。java：作者が Java 側の変更や案内で対処できる。converter：変換器の対応を待つ。none：対処は不要 */
export type RemedyKind = "java" | "converter" | "none";
/** 該当箇所を調べる案内だけの対処。作者が直す内容は決まっていないので、変換器の対応待ちに数える。 */
const LOOKUP_ONLY = /^JSON レポート[^、]*を確認する$/;
export function remedyKind(w: Pick<ReportWarning, "severity" | "remedy">): RemedyKind {
  if (w.severity === "info" || w.remedy === "不要") return "none";
  return w.remedy === UNDECIDED || LOOKUP_ONLY.test(w.remedy) ? "converter" : "java";
}
const REMEDY_KIND: Record<RemedyKind, { label: string; heading: string; note: string }> = {
  java: { label: "Java 側で対処可", heading: "Java 側で対処できる項目", note: "作者が Java 側のワールド・データパックの修正や、プレイヤーへの案内で対処できる項目です。上から順に確認してください。" },
  converter: { label: "変換器の対応待ち", heading: "変換器の対応待ち（対処は未定）", note: "変換器が対応していない項目です。Java 側で直す内容は決まっていません。該当の仕掛けが BE で動かない、または変わり得る箇所の確認に使ってください。" },
  none: { label: "対処不要", heading: "対処が不要な項目（処理の記録）", note: "変換の処理の記録です。" },
};
const SEVERITIES = ["action", "caution", "info"] as const;
const REMEDY_KINDS = ["java", "converter", "none"] as const;

/** 詳細の表に、同じ区分・重大度・分野・コードの警告を出す上限。超えた分は件数だけを出す。 */
export const MARKDOWN_ROWS_PER_CODE = 20;

/** 出現順を保って分ける。 */
function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item); else groups.set(key(item), [item]);
  }
  return groups;
}

/** コード別の表の理由。値で文が変わるコードは、最も多い文と残りの種類数を出す。 */
function summaryMessage(group: readonly ReportWarning[]): string {
  const messages = [...groupBy(group, w => w.message)].sort(([, a], [, b]) => b.length - a.length);
  return messages[0]![0] + (messages.length > 1 ? `（ほか ${messages.length - 1} 種類の理由）` : "");
}

export function renderMarkdownReport(report: ConvertReport, warnings: readonly ReportWarning[], ctx: ReportContext): string {
  const { processed, notChecked } = describeScope(report, ctx);
  const count = (s: WarningSeverity) => warnings.filter(w => w.severity === s).length;
  const lines: string[] = [];
  lines.push("# 変換レポート", "");
  lines.push("Java 版のワールドを統合版（BE）に変換した結果です。変換できなかった箇所と理由を、Java 側の場所で示します。", "");
  lines.push("警告がない箇所も、BE で Java 版と同じように動くことを保証するものではありません。ゲーム内での確認はしていません。", "");
  lines.push("## 概要", "");
  lines.push(`- 入力の版: DataVersion ${ctx.dataVersion ?? "不明"}`);
  lines.push(`- 変換器の版: ${ctx.converterVersion}（地形変換器 Chunker ${ctx.chunkerVersion}、ID の対応表 Java ${ctx.mappingJavaVersion}）`);
  lines.push(`- 要対応: ${count("action")} 件、注意: ${count("caution")} 件、情報: ${count("info")} 件`);
  lines.push("", "### 検査した範囲", "");
  for (const p of processed) lines.push(`- ${p}`);
  lines.push("", "### 検査していない範囲", "");
  for (const n of notChecked) lines.push(`- ${n}`);
  const kinds = (kind: RemedyKind) => warnings.filter(w => remedyKind(w) === kind);
  if (warnings.length) {
    lines.push("", "### 警告コード別の件数", "");
    lines.push(`要対応と注意のうち、Java 側で対処できるものは ${kinds("java").length} 件、変換器の対応待ちは ${kinds("converter").length} 件です。`, "");
    lines.push("| 対処の区分 | 重大度 | コード | 件数 | 理由 |", "| --- | --- | --- | --- | --- |");
    for (const kind of REMEDY_KINDS) for (const severity of SEVERITIES) {
      const byCode = [...groupBy(kinds(kind).filter(w => w.severity === severity), w => w.code)]
        .sort(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b));
      for (const [c, group] of byCode) lines.push(`| ${REMEDY_KIND[kind].label} | ${SEVERITY[severity]} | ${c} | ${group.length} | ${cell(summaryMessage(group))} |`);
    }
  }
  if (report.rewrites?.length) {
    lines.push("", "## Tier3 の書き直し", "");
    lines.push("| ID | 対象 | 採用結果 | 理由 | Java との差 | 検証記録 |", "| --- | --- | --- | --- | --- | --- |");
    for (const { id, target, status, reason, differences, verification } of report.rewrites) {
      const label = !target ? "不明" : (target.kind === "composite" ? target.targets : [target]).map(rewriteTargetLabel).join("／");
      const checked = verification === null ? "—" : JSON.stringify(verification);
      lines.push(`| ${cell(id)} | ${cell(label)} | ${status === "adopted" ? "採用" : "不採用"} | ${cell(reason)} | ${cell(differences.join("、") || "なし")} | ${cell(checked)} |`);
    }
  }
  const triggers = report.scores.triggers ?? [];
  if (triggers.length) {
    lines.push("", "## プレイヤー向けの案内", "", "配布ページなどに次の案内を載せてください。", "");
    lines.push(`> BE 版では、Java 版の \`/trigger <名前> [add|set <値>]\` の代わりに、チャットで \`/je2be:trigger <名前> [add|set <値>]\` と入力します（対象: ${triggers.map(code).join("、")}）。`);
  }
  lines.push("", "## 詳細", "");
  if (!warnings.length) lines.push("警告はありません。");
  else lines.push(`同じ分野・重大度・コードの警告が ${MARKDOWN_ROWS_PER_CODE} 件を超える場合は、先頭の ${MARKDOWN_ROWS_PER_CODE} 件だけを示します。全件は JSON レポートの \`warnings\` にあります。`, "");
  for (const kind of REMEDY_KINDS) {
    const ofKind = kinds(kind);
    if (!ofKind.length) continue;
    lines.push(`### ${REMEDY_KIND[kind].heading}（${ofKind.length} 件）`, "", REMEDY_KIND[kind].note, "");
    for (const severity of SEVERITIES) for (const area of Object.keys(WARNING_AREAS) as WarningArea[]) {
      const group = ofKind.filter(w => w.severity === severity && w.area === area);
      if (!group.length) continue;
      lines.push(`#### ${SEVERITY[severity]}: ${WARNING_AREAS[area]}（${group.length} 件）`, "");
      lines.push("| どこが | 何が | なぜ | 対処 | コード |", "| --- | --- | --- | --- | --- |");
      for (const [c, same] of groupBy(group, w => w.code)) {
        for (const w of same.slice(0, MARKDOWN_ROWS_PER_CODE)) {
          // ランタイムの理由は日本語を含んでも英語の内部の文が前に付く。
          const why = w.detail && isJapanese(w.detail) && !w.detail.startsWith("unsupported runtime command: ") && w.detail !== w.message ? `${w.message}（詳細: ${w.detail}）` : w.message;
          lines.push(`| ${cell(w.where)} | ${w.what ? code(w.what) : "—"} | ${cell(why)} | ${cell(w.remedy)} | ${w.code} |`);
        }
        const omitted = same.length - MARKDOWN_ROWS_PER_CODE;
        if (omitted > 0) lines.push(`| ほか ${omitted} 件（全件は JSON レポートを参照） | — | — | — | ${c} |`);
      }
      lines.push("");
    }
  }
  return lines.join("\n").trimEnd() + "\n";
}
