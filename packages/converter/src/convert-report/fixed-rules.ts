// 理由の文字列に頼らず、警告を作る場所で決まるコードの規則。
import type { HazardKind } from "../chain-hazards.ts";
import { deferredBedrock, deferredMacro, deferredNbt, deferredRepeatOrder, deferredReward, deferredSuccess, deferredTrigger, sharedStatePrefix, type ChainDecision } from "../command-chains.ts";
import type { ConvertReport, UnsupportedObjective } from "../convert.ts";
import type { LoadBlockIssue } from "../load-blocks.ts";
import type { PlacedItemIssueKind } from "../placed-items.ts";
import type { SavedBlockIssue } from "../saved-blocks.ts";
import { classifyReason, CUSTOM_DIMENSION_REMEDY } from "./reason-rules.ts";
import type { FixedRule, WarningSeverity } from "./types.ts";

const DEFERRED_EFFECT = "先頭の比較器は点灯せず、同じ tick の後のコマンドブロックからはこのチェーンの変化が見えない（BE での動作は確認していない）";
/** ランタイムに回したチェーンの理由ごとのコード。理由の文言は command-chains.ts・command-rewrite.ts */
export function runtimeRule(chain: Pick<ChainDecision, "deferred" | "reason">): FixedRule {
  if (!chain.deferred) return { code: "CHAIN_RUNTIME", message: "BE のコマンド 1 個にできない命令があり、チェーン全体をランタイムで実行する（BE での動作は確認していない）" };
  if (chain.reason === deferredSuccess) return { code: "CHAIN_RUNTIME_DEFERRED_SUCCESS", message: `BE に任せた命令の成否を後ろの命令が使うため、チェーン全体をランタイムで、その tick のコマンドブロックがすべて動いた後に実行する。成否は BE の successCount で得る。${DEFERRED_EFFECT}` };
  if (chain.reason === deferredNbt) return { code: "CHAIN_RUNTIME_DEFERRED_NBT", message: `${deferredNbt}。${DEFERRED_EFFECT}` };
  if (chain.reason === deferredMacro) return { code: "CHAIN_RUNTIME_DEFERRED_MACRO", message: `${deferredMacro}。${DEFERRED_EFFECT}` };
  if (chain.reason === deferredBedrock) return { code: "CHAIN_RUNTIME_DEFERRED_BEDROCK", message: `${deferredBedrock}。${DEFERRED_EFFECT}` };
  if (chain.reason === deferredReward) return { code: "CHAIN_RUNTIME_DEFERRED_REWARD", message: `${deferredReward}。${DEFERRED_EFFECT}` };
  if (chain.reason === deferredTrigger) return { code: "CHAIN_RUNTIME_DEFERRED_TRIGGER", message: `${deferredTrigger}。${DEFERRED_EFFECT}` };
  if (chain.reason === deferredRepeatOrder) return { code: "CHAIN_RUNTIME_DEFERRED_REPEAT", message: `${deferredRepeatOrder}。${DEFERRED_EFFECT}` };
  if (chain.reason.startsWith(sharedStatePrefix)) return { code: "CHAIN_RUNTIME_DEFERRED_SHARED", message: `後に回したチェーンと同じ状態（スコア・タグ・storage・進捗・アイテム）を読み書きするため、前後関係を保つようにまとめて、その tick のコマンドブロックがすべて動いた後に実行する。${DEFERRED_EFFECT}` };
  return { code: "CHAIN_RUNTIME_DEFERRED", message: `委譲後のワールド読み取り、またはブロック条件の同期判定に書き込み可能な段階が必要なため、チェーン全体をランタイムで、その tick のコマンドブロックがすべて動いた後に実行する。${DEFERRED_EFFECT}` };
}

/** BE で /trigger の代わりに入力するコマンドの案内（#724） */
export const TRIGGER_GUIDE = "BE には Java の /trigger がないため、プレイヤーはチャットで /je2be:trigger <目的変数> [add|set <値>] と入力する。有効化と 1 回の消費は Java と同じ";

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
  repeat_block_state: {
    code: "CHAIN_REPEAT_BLOCK_ORDER", severity: "caution",
    message: "同じチャンクにあるリピートチェーンが同じ状態を読み書きするが、Java の実行順で動かせない。BE は順を tick ごとに入れ替える",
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

/** core の rewriteVolume の警告（#580） */
export const VOLUME_TOUCH = /^Java は選択箱（dx・dy・dz）の面に接するだけのエンティティを選ばないが、BE は選ぶ/;
export const VOLUME_TOUCH_RULE = {
  code: "CMD_SELECTOR_VOLUME_TOUCH",
  message: "範囲（dx・dy・dz）の選択箱の面にちょうど接するエンティティ（壁に押し付けたプレイヤーなど）を、BE では選ぶ。幅 1 の x・z 軸と distance との併用では、箱を縮めて Java に合わせられない",
  remedy: "接するだけの位置で選ばれて困る場合は、Java 側で dx・dz を 1 以上にするか、境界を壁の面からずらす",
};
/** 同じ差がデータパックの関数の行にあるとき（#835） */
export const DP_VOLUME_TOUCH_RULE = { ...VOLUME_TOUCH_RULE, code: "DP_SELECTOR_VOLUME_TOUCH" };

/** core の rewriteSelector の警告（#1210） */
export const SELECTOR_NAME = /^BE の name= は、プレイヤー以外の名前を/;
export const SELECTOR_NAME_RULE: FixedRule = {
  code: "CMD_SELECTOR_NAME",
  message: "セレクタの name= を BE が比べるとき、プレイヤー以外の名前の扱いが Java と異なる。BE は大文字と小文字を区別せず、色などの書式コードも名前の一部として比べ、名前のないエンティティを種類の名前（Cow など）では選ばない",
  remedy: "名前に色などの書式がある場合や、種類の名前で選んでいる場合は、Java 側で name= の代わりに tag= や type= を使う",
};
export const DP_SELECTOR_NAME_RULE: FixedRule = { ...SELECTOR_NAME_RULE, code: "DP_SELECTOR_NAME" };
/** command-rewrite.ts の untrackedFacing（#1341） */
const FACING_UNTRACKED = /^床・天井のボタンとレバーの向きをランタイムが追えない/;
export const FACING_UNTRACKED_RULE: FixedRule = {
  code: "CMD_FACING_UNTRACKED",
  message: "床・天井のボタンかレバーを置くか写すコマンドが BE のコマンドブロックに残り、ランタイムが向き（facing）を覚えられない。その位置の facing を調べる条件は、失敗するか、前の向きで判定する",
  remedy: "Java 側でこのコマンドをデータパックの関数に移す",
};
/** core の書き換えの警告のうち、専用のコードを持つもの */
export const rewriteWarningRule = (message: string, area: "command_block" | "datapack"): FixedRule | undefined =>
  FACING_UNTRACKED.test(message) ? FACING_UNTRACKED_RULE : VOLUME_TOUCH.test(message) ? area === "datapack" ? DP_VOLUME_TOUCH_RULE : VOLUME_TOUCH_RULE
    : SELECTOR_NAME.test(message) ? area === "datapack" ? DP_SELECTOR_NAME_RULE : SELECTOR_NAME_RULE : undefined;

export const CMD_INVALID: FixedRule = { code: "CMD_INVALID", message: "ワールドの版の Java コマンドとして読めない", remedy: "Java 側でこのコマンドが動くか確かめる" };
export const CMD_REWRITE_CHANGED: FixedRule = { code: "CMD_REWRITE_CHANGED", message: "BE のコマンドに書き換えたが、意味や見た目が変わり得る" };
export const CMD_DISPLAY_MODEL: FixedRule = { code: "CMD_DISPLAY_MODEL", message: "表示モデルの描画に近似または省略がある" };
export const CHAIN_BLOCK_SKIPPED: FixedRule = {
  code: "CHAIN_BLOCK_SKIPPED",
  message: "チェーンのこのコマンドブロックはランタイム・BE のどちらでも実行できず、BE では失敗したものとして扱う。チェーンの残りのブロックは実行する",
};
/** 省いたブロックの理由が作者に説明できる形なら、汎用文に理由と対処を足す（#838） */
export function skippedBlockRule(reason: string): FixedRule {
  const cause = /^unsupported (?:(?:runtime command|block NBT): |execute on )/.test(reason) ? classifyReason("chain", reason) : undefined;
  return cause ? { ...CHAIN_BLOCK_SKIPPED, message: `${CHAIN_BLOCK_SKIPPED.message}。理由: ${cause.message}`, remedy: cause.remedy } : CHAIN_BLOCK_SKIPPED;
}
/** ランタイム専用コマンドの未対応は、reason が共通なので error の文で分ける。知らない error は undefined で、reason の汎用文になる（#838） */
export const runtimeCommandRule = (error = ""): FixedRule | undefined => error.startsWith("unsupported runtime command: ") ? classifyReason("datapack", error) : undefined;
export const recipeRule = (error = ""): FixedRule | undefined => /^recipe /.test(error) ? classifyReason("datapack", error) : undefined;
export const functionDirectoryRule = (dir: string): FixedRule => ({ code: "DP_FUNCTION_DIRECTORY", message: `パックの版では読まれないディレクトリ名（${dir}）の関数・タグは同梱していない`, remedy: "Java 側で、パックの版に合うディレクトリ名（1.21 以降は function、それより前は functions）か確かめる" });
export const omittedRule = (dir: string): FixedRule => ({ code: "DP_OMITTED", message: `${dir} は移植の対象外で、BE ワールドに入れていない` });
export const SCORE_TRIGGER_INPUT: FixedRule = {
  code: "SCORE_TRIGGER_INPUT", message: TRIGGER_GUIDE,
  remedy: "マップ内の案内（看板・本・tellraw など）が /trigger を示す場合は、配布ページなどで BE では /je2be:trigger と入力するよう案内する",
};
/** 保存済みの目的変数の、再現しない設定（#855）。コマンドで追加する目的変数は RUNTIME_COMMAND_FORMS の SCORE_CRITERION・SCORE_DISPLAY */
export const SCORE_OBJECTIVE_RULES: Record<UnsupportedObjective["kind"], FixedRule & { severity: WarningSeverity }> = {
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
export const SCORE_TEAM_UNSUPPORTED: FixedRule = {
  code: "SCORE_TEAM_UNSUPPORTED",
  message: "scoreboard.dat に保存されたチームは BE ワールドに移していない。メンバーの所属と、味方への攻撃・色・名札・衝突・接頭辞などの設定は失われる",
};
export const WORLD_DIFFICULTY_LOCK_UNSUPPORTED: FixedRule = {
  code: "WORLD_DIFFICULTY_LOCK_UNSUPPORTED",
  message: "Java の難易度ロックを BE で再現できないため、変換後は難易度を変更できる",
};
export const WORLD_BORDER_UNSUPPORTED: FixedRule = {
  code: "WORLD_BORDER_UNSUPPORTED",
  message: "Java のワールドボーダーを BE で再現できないため、行動範囲の制限と、境界の外で受けるダメージがなくなる",
  remedy: "プレイヤーが範囲の外に出ると困る場合は、Java 側で、境界の位置をバリアブロックなどの壁で囲む",
};
export const WORLD_CUSTOM_DIMENSION: FixedRule = {
  code: "WORLD_CUSTOM_DIMENSION",
  message: "BE にないカスタムディメンションのため、地形・ブロック・エンティティを BE ワールドに移していない",
  remedy: CUSTOM_DIMENSION_REMEDY,
};
export const WORLD_RESOURCE_PACK: FixedRule = {
  code: "WORLD_RESOURCE_PACK",
  message: "ワールドに同梱された Java のリソースパックのうち、BE ワールドに入れたのは、item_display が見せるアイテムのモデルとそのテクスチャだけ。ほかの独自のテクスチャ・モデル・フォント・音などは BE では表示・再生されない",
};
export const WORLD_RESOURCE_PACK_UNREADABLE: FixedRule = {
  code: "WORLD_RESOURCE_PACK_UNREADABLE",
  message: "ワールドに同梱された Java のリソースパックを読み取れず、item_display のモデルも BE ワールドに入れていない",
  remedy: "Java 側で同梱の resources.zip が開けるか確かめる",
};
export const WORLD_RESOURCE_PACK_MODEL: FixedRule = {
  code: "WORLD_RESOURCE_PACK_MODEL",
  message: "同梱リソースパックのモデルのうち、item_display の見た目に近似または省略がある",
};
export const WORLD_GENERATED_STRUCTURES: FixedRule = {
  code: "WORLD_GENERATED_STRUCTURES",
  message: "ワールドの generated/ に保存された構造物ファイルは BE ワールドに入れていない。この場所のファイルを読み込む仕掛けは、BE では構造物を置けない",
  remedy: "仕掛けで使う構造物は、Java 側であらかじめワールドに設置しておき、読み込みの代わりに clone で複製する。使っていないファイルなら対処は不要",
};
export const GENERATED_STRUCTURE_RULES = {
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
export const LOAD_BLOCK_RULES: Record<LoadBlockIssue["kind"], FixedRule & { severity: WarningSeverity }> = {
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
  lost: {
    code: "LOAD_CONTENTS_UNSUPPORTED", severity: "action",
    message: "LOAD ストラクチャーブロックが置く構造物のうち、BE では復元しないエンティティかブロックのデータがある。ブロックと、そのほかの対応するデータは置かれる",
    remedy: "詳細の要素を仕掛けが使うかを確認する。使う場合は、対応する種類（marker・interaction・容器のアイテムなど）に置き換えるか、読み込みの後に関数で置く。飾りだけなら対処は不要",
  },
  approximated: {
    code: "LOAD_CONTENTS_APPROXIMATED", severity: "caution",
    message: "LOAD ストラクチャーブロックが置く構造物のうち、見た目や細部が Java と異なるエンティティかブロックのデータがある",
  },
};
/** 置かれたアイテムの警告（容器・書見台 #842、額縁 #852）。何が失われるかは Chunker 1.21.0 と BDS の実測による */
export const ITEM_RULES: Record<PlacedItemIssueKind, FixedRule & { severity: WarningSeverity }> = {
  custom_data: {
    code: "ITEM_CUSTOM_DATA_LOST", severity: "action",
    message: "置かれたアイテムの独自データ（custom_data・custom_model_data・旧 tag の独自キー）を BE に移せず、このデータを調べるコマンドの条件に一致しない",
  },
  book_click: {
    code: "ITEM_BOOK_CLICK_LOST", severity: "action",
    message: "置かれた本の文のクリック操作は BE で動かない（文は残る）",
    remedy: "Java 側で、本のクリックの代わりに、ボタンやコマンドを実行する看板を使う",
  },
  adventure: {
    code: "ITEM_ADVENTURE_LOST", severity: "action",
    message: "置かれたアイテムの can_break・can_place_on の全部または一部が失われ、アドベンチャーモードで Java と同じブロックを壊す・置くことができない",
    remedy: "Java 側で、ブロックタグや状態の条件を使わず、ブロックの ID だけを並べる",
  },
  appearance: {
    code: "ITEM_APPEARANCE_LOST", severity: "caution",
    message: "置かれたアイテムのこのデータは、コマンドの条件で比べる値だけを移した。モデルや光沢の見た目は BE の元のアイテムのまま",
    remedy: "見た目の違いが遊ぶうえで問題になるときは、名前か説明で見分けられるようにする",
  },
  text: {
    code: "ITEM_TEXT_CHANGED", severity: "caution",
    message: "置かれたアイテムの名前・説明・本の文のうち、固定の文字と 16 色・太字などの書式以外は移らない（16 進の色は近い色になり、翻訳はキーがそのまま表示され、キー割り当て・スコア・セレクタ・NBT は空になる）",
  },
  dropped: { code: "ITEM_DATA_LOST", severity: "caution", message: "置かれたアイテムのこのデータは BE に移らない" },
  unverified: { code: "ITEM_DATA_UNVERIFIED", severity: "caution", message: "置かれたアイテムのこのデータが BE に移るかは確認していない" },
};
export const ITEM_CONTAINER_LOCK: FixedRule = {
  code: "ITEM_CONTAINER_LOCK_UNSUPPORTED",
  message: "容器の鍵（lock）の条件を BE で調べられない。容器は鍵なしで置かれ、誰でも開けられる",
  remedy: "Java 側で、鍵の条件をアイテムの ID（items）・名前（custom_name）・custom_data のどれかにする",
};
/** 書見台の開いたページと容器のルートテーブル（#952） */
export const SAVED_BLOCK_RULES: Record<SavedBlockIssue["kind"], FixedRule & { severity: WarningSeverity }> = {
  lectern_page: {
    code: "ITEM_LECTERN_PAGE", severity: "caution",
    message: "書見台の開いたページは、そのページを含む見開きとして移る。BE は見開き単位でページを持つため、比較器の出力が Java と異なることがある",
    remedy: "比較器でページを読む仕掛けがあれば、BE での出力に合わせて赤石の回路を直す",
  },
  loot_table: {
    code: "ITEM_CONTAINER_LOOT_TABLE", severity: "action",
    message: "容器の中身を決めるルートテーブル（LootTable）を BE で同じように再現できない。中身が出ないか、Java と違う中身になる",
    remedy: "Java 側で容器を一度開けて中身を確定させるか、アイテムを直接入れる",
  },
};
/** 初期ゲームルールの警告文はルールごとに initial-game-rules.ts が作る。ここは一覧に載せる要約。 */
export const GAME_RULE_SUMMARIES: Record<NonNullable<ConvertReport["gameRules"]>["issues"][number]["code"], string> = {
  GAME_RULE_UNSUPPORTED: "BE に対応するゲームルールがなく、Java の既定値から変えた設定を移していない",
  GAME_RULE_UNKNOWN: "知らないゲームルールで、BE での対応と Java の既定値を確認できていない",
  GAME_RULE_INVALID_VALUE: "保存値をこのゲームルールの値として読み取れない",
  GAME_RULE_OUT_OF_RANGE: "保存値が BE で設定できる範囲の外にある",
};

export const TIER3_REJECTED: FixedRule = {
  code: "TIER3_REWRITE_REJECTED",
  message: "Tier3 の書き直しを取り込めなかった",
  remedy: "採用結果にある理由を確認し、必要なら元のワールドから書き直しを検証し直す",
};

/** The analysis of chains and shared state cannot see into an adopted Bedrock implementation (#1152). */
export const TIER3_BEDROCK: FixedRule = {
  code: "TIER3_BEDROCK_IMPLEMENTATION",
  message: "関数の中身を BE 側の実装（Tier3）に置き換えた。変換器は実装が読み書きする状態を検査しないため、同じ状態に触れるほかのチェーンとの前後関係は警告に出ない",
  remedy: "検証記録のシナリオが、同じスコア・storage・ブロックに触れる仕掛けを含むかを確認する",
};
