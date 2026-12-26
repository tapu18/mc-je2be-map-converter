// 分野ごとの規則と、変換の JSON の reason・issues の分類。
import { boatWarning, bossbarDisplayLoss, damageCauseLoss, damageTypeUnsupported, mannequinReasons, spectateViewLoss, summonShapeErrors, type initialEntityKeys } from "@je2be/core";
import { SAVED_FORCELOAD_LIMITS } from "../saved-forceload.ts";
import { JAPANESE, UNDECIDED } from "./text.ts";
import type { Rule, WarningArea } from "./types.ts";

// execute on target / attacker の実行者が interaction と確定しない行（#1064）
const CLICK_TARGET = "execute on target で、対象が interaction だと確認できない。interaction なら最後に右クリックしたプレイヤーを選ぶが、モブの攻撃対象は安定版 Script API で読めず、モブが対象なら命令は失敗する";
const CLICK_ATTACKER = "execute on attacker で、対象が interaction だと確認できない。interaction なら最後に左クリックしたプレイヤーを選ぶが、モブやプレイヤーを最後に攻撃した相手は安定版 Script API で読めず、それらが対象なら命令は失敗する";
/** equipmentReadWarnings の文（#1180） */
const EQUIPMENT_TARGET = /^(?:equipment|HandItems|ArmorItems): the runtime reads (?:this path only when the target is|a field of a slot only through a filter) /;
const EQUIPMENT_TARGET_MESSAGE = "equipment（旧版の HandItems・ArmorItems を含む）の読み取りで、対象の種類か、スロットのアイテムの種類を確認できない。BE ではプレイヤーの装備はすべて読めるが、モブは防具立て・ゾンビ・スケルトン・ピグリン・村人・銅ゴーレムだけが、スロットのアイテムの種類と個数を読める。ほかの形やほかのモブでは命令が失敗する";
const EQUIPMENT_TARGET_REMEDY = "JSON レポートの詳細で読める対象を確認する。対象がプレイヤーなら、Java 側でセレクタに type=player を付けるか @a・@p で選ぶ。モブが対象なら、手持ちの成分を読む代わりにタグやスコアで状態を記録する。HandItems[0].Count のように番号で読む行は、HandItems[{id:\"…\"}].Count のようにアイテムの種類で絞る";
/** itemWriteWarnings の文（#1353、#1417） */
const FRAME_ITEM_TYPE = /^Item: an item frame can show only the item types /;
const FRAME_ITEM_TYPE_MESSAGE = "額縁かもしれない対象へ、アイテムをほかの場所から写している。BE の額縁に入れられるのは、コマンドとデータパックに ID が出てくる種類のアイテムだけで、ほかの種類を額縁へ写すと命令は失敗し、額縁は変わらない";
const FRAME_ITEM_TYPE_REMEDY = "写す種類の ID がコマンドかデータパックのどこかに書かれていれば不要。プレイヤーが持ち込む種類などを額縁へ写す場合は、その種類を Item set value で書く行を Java 側に加える";
const ITEM_WRITE = /^Item: a new dropped item takes the place of the old one/;
const ITEM_WRITE_MESSAGE = "落下アイテムの中身の書き換えは、同じ位置に新しい個体を出して置き換える。位置・速度・タグ・スコア・UUID・PickupDelay・Age などは引き継ぐが、BE 固有の拾得遅延は最初からになり、乗せている・乗っているエンティティとの関係と、ランタイムが数える前からあったアイテムの経過時間は引き継がない";
const ITEM_WRITE_REMEDY = "書き換えた直後に拾わせる場面があれば、拾えるまでの時間を確かめる";
/** wholeItemReadWarnings の文（#1497） */
const WHOLE_ITEM = /^whole NBT of a dropped item: /;
const WHOLE_ITEM_MESSAGE = "落下アイテムの NBT 全体の読み取りは、BE で読めるキー（位置・速度・向き・UUID・タグ・名前・火・接地・重力なし・所有者・中身と、わかっている PickupDelay・Age）だけを返す。Health・Air・Invulnerable などのキーと、薬の種類・本の中身・色など BE から読めないアイテムのコンポーネントは入らず、写した先に移らない";
const WHOLE_ITEM_REMEDY = "写すのが名前・説明・エンチャント・個数・耐久値・custom_data のアイテムなら不要。薬や本などを写す場合は、NBT を写す代わりに元のエンティティを tp で動かす";
/** selectorNameWarnings の文（#1210） */
const SELECTOR_NAME_TARGET = /^name=: the runtime cannot read the Java name of /;
const SELECTOR_NAME_TARGET_MESSAGE = "セレクタの name= が、村人の職業・ボートの木材・落下中のブロック・落ちているポーションなど、データで変わる Java の名前と一致し得る。これらの名前は読めず、CustomName のないそのエンティティが候補にあると命令が失敗する";
const SELECTOR_NAME_TARGET_REMEDY = "Java 側で name= の代わりに tag= で選ぶ。ほかの種類に付けた名前で選んでいる場合は type= を付ける";
/** frameSelectorWarnings の文（#1222） */
const FRAME_SELECTOR = /^type=item_frame: frames that players place cannot /;
const FRAME_SELECTOR_MESSAGE = "セレクタの type=item_frame・type=glow_item_frame は、ワールドに保存されていた額縁とコマンドで召喚した額縁を選ぶ。BE の額縁はブロックのため、プレイヤーが置いた額縁は選ばれない";
const FRAME_SELECTOR_REMEDY = "対象が保存された額縁か summon で作った額縁なら不要。プレイヤーに額縁を置かせる仕掛けは、Java 側で summon で作った額縁を使うように直す";
const CLICK_TARGET_REMEDY = "interaction が対象なら、Java 側でセレクタに type=interaction を付ける。モブが対象なら、攻撃対象を明示的に管理する";
const CLICK_ATTACKER_REMEDY = "interaction が対象なら、Java 側でセレクタに type=interaction を付ける。それ以外が対象なら、攻撃した相手を明示的に管理する";
export const CUSTOM_DIMENSION_REMEDY = "Java 側で、カスタムディメンションの内容と処理をオーバーワールド・ネザー・エンドのいずれかに移す";

const GRAMMAR_REMEDY = "詳細の案内に従って版別文法を導入し、変換し直す。対象外の版は変換できない";

const versionUpgrade: Rule = {
  code: "CMD_VERSION_UPGRADE", pattern: /^\d[\d.]* → \d[\d.]*: /,
  message: "旧版の書き方を新しい版の形に正確に直せない", remedy: "Java 側で対象の版の書き方に直す",
};
const functionVersionUpgrade: Rule = {
  ...versionUpgrade, message: "関数の行の旧版の書き方を新しい版の形に正確に直せない。関数は同梱したが、この行だけが実行時に失敗し、関数の残りは動く",
  remedy: "Java 側で対象の版の書き方に直す。行が return を含むなら、条件が成り立っても関数がそこで終わらない場合があるので先に直す",
};

type UnsupportedInitialKey = { [K in keyof typeof initialEntityKeys]: typeof initialEntityKeys[K] extends "unsupported" ? K : never }[keyof typeof initialEntityKeys];
/** 保存エンティティ・召喚の初期状態（core の initialEntityKeys）で再現しないキーの日本語名。NoAI は歩くモブの一部（core の noAiTypes）だけ再現する（#1179、#1295）。キーを足すと型で落ちる。 */
const UNSUPPORTED_INITIAL_KEYS: Record<UnsupportedInitialKey | "NoAI", string> = {
  Invulnerable: "ダメージを受けない設定", DeathLootTable: "倒したときのドロップ（ルートテーブル）", Marker: "防具立てのマーカー化（当たり判定なし）",
  Silent: "音を出さない設定", NoAI: "この種類の AI の停止", active_effects: "ステータス効果", Small: "防具立ての小型化", ShowArms: "防具立ての腕の表示",
  NoBasePlate: "防具立ての台座の非表示", CustomNameVisible: "名前の常時表示", Pose: "防具立てのポーズ",
};
/** prepareEntityInitialState（core の features/entity/initial-state.ts）が返す英語の理由。保存エンティティと召喚 NBT で共通 */
const initialStateRules: Rule[] = [
  { code: "ENTITY_HEALTH_APPROXIMATED", pattern: /^Health: clamped to the native Bedrock health range/, message: "満タンでない体力（Health）を BE の体力の範囲に収めて設定した。最大体力が Java と違う種類では割合が変わり、体力を持たない種類には設定しない" },
  { code: "ENTITY_HEALTH_INVALID", pattern: /^Health: expected a finite positive health/, message: "体力（Health）が 0 以下か数でなく、BE では初期化できない" },
  { code: "ENTITY_ARMOR_STAND_ONLY", pattern: /^(Invisible|NoGravity): implemented for armor stands only$/, summary: "透明化（Invisible）・重力の無効化（NoGravity）は防具立てでだけ再現し、ほかの種類では再現しない", message: (m) => `${m[1] === "Invisible" ? "透明化" : "重力の無効化"}（${m[1]}）は防具立てでだけ再現し、この種類では再現しない` },
  { code: "ENTITY_STATE_INVALID", pattern: /^(\w+): expected an integer boolean$/, summary: "真偽値のキーの値が整数でなく、再現しない", message: (m) => `${m[1]} の値が整数の真偽値でなく、再現しない`, remedy: "Java 側で値を 0b または 1b にする" },
  { code: "ENTITY_AGE", pattern: /^Age: Bedrock cannot give this type an age$/, message: "成長までの時間（Age）はこの種類の BE のモブに設定できず、引き継がない" },
  { code: "ENTITY_NAME", pattern: /^(CustomName: |unsupported entity NBT: CustomName )/, message: "名前（CustomName）の一部を再現できない" },
  {
    code: "ENTITY_STATE_UNSUPPORTED", pattern: new RegExp(`^(${Object.keys(UNSUPPORTED_INITIAL_KEYS).join("|")}): `),
    summary: `BE で設定する汎用の方法がない初期状態（${Object.keys(UNSUPPORTED_INITIAL_KEYS).join("・")}）は再現しない`,
    message: (m) => `${UNSUPPORTED_INITIAL_KEYS[m[1] as keyof typeof UNSUPPORTED_INITIAL_KEYS]}（${m[1]}）は BE で設定する汎用の方法がなく、再現しない`,
  },
];

// give・item replace は動くが、渡したアイテムに残る差（core の features/item/components.ts、#895）
const ITEM_APPEARANCE = "アイテムは渡すが、名前・説明・ツールチップ・モデル・光沢などの見た目の一部を再現しない";
const ITEM_LOSS_REMEDY = "JSON レポートの詳細で該当するコンポーネントを確認する";
const ITEM_EFFECT = "アイテムは渡すが、属性・食べ物・最大数などの働きを変えるコンポーネントを再現しない。BE の元のアイテムと同じ働きをする";

// bossbar の状態は再現し、表示だけをアクションバーで近似する（core の features/bossbar、#949）
const BOSSBAR_DISPLAY = "bossbar のボスバーは、名前と █ を並べた文字でアクションバーに表示する。値・最大値・表示の有無・対象のプレイヤーは Java と同じに扱う。位置と見た目は異なり、title … actionbar の文を出している間はボスバーを表示しない";
const BOSSBAR_REMEDY = "アクションバーを常に使うマップでは、どちらかの情報をサイドバーやチャットに移す";

// spectate は、プレイヤーとカメラを対象に合わせ続けて近似する（core の features/spectate、#1137）
const SPECTATE_VIEW = "spectate は、カメラを対象の目の位置と向きに毎 tick 合わせて近似する。成否・解除の条件とプレイヤーの位置は Java と同じに扱う。モブ固有の見え方（クリーパーなどの画面効果）と、プレイヤーの操作による観戦対象の切り替えは再現しない";
// 銅ゴーレムの NoAI は移動の速さを 0 にして止める（#1179、docs/findings/04-Script-API/1136-copper-golem.md）
const GOLEM_STOP = "銅ゴーレムの停止（NoAI）は、移動の速さを 0 にして近似する。Java は止めた時点で手持ちを納品しないが、BE では納品先の箱の前で止めると納品を終える";
const GOLEM_STOP_REMEDY = "止めるときにゴーレムが納品先の箱の近くにいないかを確かめる。近い場合は、Java 側で納品先の箱から離れた位置で止める";
/** core の attributeLoss（features/attribute/loss.ts、#961）。属性の値はランタイムが持ち、理由は BE で働かない点を示す */
export const ATTRIBUTE_LOSS = /^attribute (\w+): /;
const ATTRIBUTE = "attribute が、BE で変えられない属性か値を設定している。コマンドの成否と読み取る値は Java と同じだが、BE の動作は変わらない";
const ATTRIBUTE_REMEDY = "JSON レポートの詳細で属性と理由を確認する。進行に必要なら、Java 側で BE でも働く効果（effect）などに置き換える";
const SPECTATE_REMEDY = "演出の場面を実際に見て、カメラの動きと、終わった後に視点が戻ることを確かめる";

// damage は BE の applyDamage で行い、BE にない原因は防具・効果の扱いが同じ原因で代える（core の features/damage、#962）
const DAMAGE_CAUSE = "damage のダメージ種別（generic・in_wall など）に当たる原因が BE にないため、防具と効果の扱いが同じ別の原因で与える。ダメージの量・成否は Java と同じ種別の扱いにし、死亡メッセージが変わる";
const DAMAGE_REMEDY = "このダメージで倒れる場面があれば、死亡メッセージを確かめる。気になる場合は showDeathMessages を切る";

/**
 * ランタイム専用コマンドの未対応の形（core の runtimeCommandRejection、#838）。ここに当たらない形は *_RUNTIME_COMMAND の汎用文で受ける。
 * pattern は「unsupported runtime command: 」に続く理由に当てる。
 */
const RUNTIME_COMMAND_FORMS: { suffix: string; pattern: string; message: string; remedy: string; chainEffect?: string }[] = [
  { suffix: "SCORE_CRITERION", pattern: "scoreboard: unsupported score form: criterion ", message: "scoreboard objectives add の判定基準（health や統計など）に、ランタイムが対応していないものがある。目的変数が作られないため、これを使う後の命令も失敗する", remedy: "Java 側で、判定基準を dummy にしてコマンドで値を更新する形にできるか確かめる" },
  { suffix: "SCORE_OBJECTIVE_NAME", pattern: "scoreboard: unsupported score form: display name", message: "scoreboard objectives add の表示名に、色・書式や動的な値（セレクタなど）がある。目的変数が作られないため、これを使う後の命令も失敗する", remedy: "Java 側で表示名を色・書式のない固定の文字にする" },
  { suffix: "SCORE_DISPLAY", pattern: "scoreboard: BE keeps numeric scores", message: "スコアボードの表示設定（表示名の書式、数値の書式 numberformat、ハート表示、チーム色のサイドバーなど）は BE のスコアボードで再現できない。スコアの値には影響しない", remedy: "Java 側で、見せたい文字を tellraw や title などスコアボード以外で表示する" },
  { suffix: "BOSSBAR_NAME", pattern: "bossbar: name: ", message: "bossbar の名前の nbt 成分が、ランタイムで読めない値を参照している。名前は変わらず、add ではボスバーが作られない", remedy: "Java 側で名前を固定の文字・スコア・storage の値にする" },
  { suffix: "STORAGE", pattern: "data: unsupported storage form", message: "data … storage に、ランタイムが対応していない値の取得元（from block など）か書き方がある", remedy: "JSON レポートで未対応の形を確認する" },
  { suffix: "RANDOM_SEQUENCE", pattern: "random: (?:named sequence|sequence seed)", message: "random に乱数列の名前かシードを指定している。BE では Java と同じ順の値を再現できない", remedy: "Java 側で乱数列の名前・シードを外して random value <範囲> の形にする。決まった順の値が必要なら、値を storage やスコアに並べて順に読む", chainEffect: "この命令は失敗する" },
  { suffix: "DAMAGE_TYPE", pattern: `damage: ${damageTypeUnsupported}`, message: "damage に、データパック独自のダメージ種別を指定している。BE に独自の種別はなく、防具・無敵時間・難易度の扱いを決められない", remedy: "Java 側で、同じ扱いになる標準のダメージ種別（out_of_world・generic・mob_attack など）に替える", chainEffect: "この命令は失敗する" },
  { suffix: "TEXT_NBT", pattern: "(?:tellraw|title): nbt text component: ", message: "tellraw・title の nbt 成分が、ランタイムで読めない値（未対応のエンティティ・ブロックの NBT など）を参照している。文は表示されない", remedy: "JSON レポートで読めないパスを確認し、Java 側で値を storage かスコアに移してから表示する" },
  { suffix: "DISPLAY_TEXT", pattern: "summon: (?:Error: )?text: ", message: "text_display の text に、BE の文字にできない成分（nbt・keybind・object などの動的なテキスト）がある。表示エンティティは召喚されない", remedy: "Java 側で text を固定の文字やスコアの表示だけにする" },
  { suffix: "DISPLAY_MATRIX", pattern: "summon: (?:Error: )?transformation: matrix decomposition", message: "表示エンティティの transformation が 16 個の数の行列で、回転や軸ごとに違う拡大を含む。ランタイムが読める行列は平行移動と均一な拡大だけで、表示エンティティは召喚されない", remedy: "Java 側で transformation を translation・left_rotation・scale・right_rotation に分けて書く" },
];
const runtimeCommandRules = (prefix: "DP" | "CHAIN", effect: string): Rule[] => RUNTIME_COMMAND_FORMS.map(form => ({
  code: `${prefix}_RUNTIME_COMMAND_${form.suffix}`, pattern: new RegExp(`^unsupported runtime command: ${form.pattern}`), message: `${form.message}。${prefix === "CHAIN" && form.chainEffect || effect}`, remedy: form.remedy,
}));

/** core の rewriteRecipe の、データパックのレシピを指す行（#896）。take はレシピを覚えていない状態が変わらないので、進行には影響しない */
export const RECIPE_TAKE = /^recipe take \S+: データパックのレシピは BE に移していない/;
const recipeRules = (prefix: "DP" | "CMD"): Rule[] => [
  { code: `${prefix}_RECIPE_UNCONVERTED`, pattern: /^recipe .*: 定義を BE に変換できなかったレシピを/, message: "recipe がデータパックのレシピを指しているが、その定義を BE に変換できなかった。行は失敗し、プレイヤーはこのレシピで作れない", remedy: "同じレシピの DP_RECIPE_UNSUPPORTED の理由を見て定義を直すか、Java 側で作るアイテムを別の手段（give、loot、村人の取引など）で渡す" },
  { code: `${prefix}_RECIPE_GIVE`, pattern: /^recipe give \S+: データパックのレシピは BE に移していない/, message: "recipe give がデータパック独自のレシピを指しているが、レシピの定義を BE に移していない。行は失敗し、プレイヤーはこのレシピで作れない", remedy: "Java 側で、このレシピで作るアイテムを別の手段（give、loot、村人の取引など）で渡す" },
  { code: `${prefix}_RECIPE_TAKE`, pattern: RECIPE_TAKE, message: "recipe take がデータパック独自のレシピを指しているが、レシピの定義を BE に移していない。行は失敗するが、プレイヤーがレシピを覚えていない状態は Java と同じ", remedy: "行の成否を使っていなければ不要" },
];

/** 保存された mannequin の理由（core の mannequinReasons、#1301）。理由を足すと、ここに行がなければ型検査が落ちる */
const MANNEQUIN_EQUIPMENT = { code: "ENTITY_MANNEQUIN_EQUIPMENT", message: "mannequin の装備は、メインハンドのアイテムの種類と個数だけを引き継ぐ。ほかの部位・耐久値と、読み取れない装備は引き継がない" };
const MANNEQUIN_ATTRIBUTE = { code: "ENTITY_MANNEQUIN_ATTRIBUTE", message: "mannequin の属性は大きさ（scale）だけを引き継ぎ、ほかの属性は引き継がない" };
const MANNEQUIN_BEHAVIOR = { code: "ENTITY_MANNEQUIN_BEHAVIOR", message: "mannequin は、重力・押される動きがなく、通常のダメージを受けないものとして再配置する（kill では消える）" };
const MANNEQUIN_RULES: Record<keyof typeof mannequinReasons, { code: string; message: string }> = {
  equipmentShape: MANNEQUIN_EQUIPMENT, equipmentSlot: MANNEQUIN_EQUIPMENT, equipmentItem: MANNEQUIN_EQUIPMENT, equipmentDamage: MANNEQUIN_EQUIPMENT,
  pose: { code: "ENTITY_MANNEQUIN_POSE", message: "mannequin の姿勢は立ち姿と屈んだ姿だけを再現し、ほかの姿勢は立ち姿にする" },
  attribute: MANNEQUIN_ATTRIBUTE, attributeShape: MANNEQUIN_ATTRIBUTE,
  scale: { code: "ENTITY_MANNEQUIN_SCALE", message: "mannequin の大きさ（scale）は 1 と 1.2 だけを再現し、ほかの値は 1 にする。属性の修飾子は引き継がない" },
  profile: { code: "ENTITY_MANNEQUIN_SKIN", message: "mannequin の外見（profile のスキン）を引き継がず、同梱の固定スキン 1 枚で代替する。どの mannequin も同じ見た目になる" },
  immovable: MANNEQUIN_BEHAVIOR, invulnerable: MANNEQUIN_BEHAVIOR,
};
const mannequinRules: Rule[] = Object.entries(MANNEQUIN_RULES).map(([key, rule]) => ({
  ...rule, pattern: new RegExp(`^${mannequinReasons[key as keyof typeof mannequinReasons].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
}));

/** ブロックタグの条件（block-tags.ts、#1275） */
const BLOCK_TAG = /^unsupported block tag: /, BLOCK_TAG_AMBIGUOUS = /^ambiguous block tag: /;
/** lostStateWarnings の文（#1341） */
const BLOCK_STATE = /^ambiguous block state: /;
const BLOCK_STATE_MESSAGE = " execute if|unless block が、BE のブロックに残らない状態（チェストの type、頭の rotation、葉の distance など）を調べている。状態が違うブロックを見分けられず、その位置では if も unless も失敗する。ボタンとレバーの facing は対象外で、ランタイムが覚えて判定する。ピストンの頭は、いつも short=false とみなす";
const BLOCK_STATE_REMEDY = "JSON レポートの error で該当するブロックと状態を確認し、Java 側で、その状態を条件から外すか、スコアやタグに記録して調べる";
const BLOCK_TAG_REMEDY = "JSON レポートの error で該当するタグと理由を確認し、Java 側でタグを定義するか、個々のブロックを調べる条件に書き換える";
const BLOCK_TAG_AMBIGUOUS_MESSAGE = " execute if|unless block のブロックタグ（#…）に、BE では判定できない組み合わせがある。タグの中と外の Java ブロックが同じになる BE のブロックと、条件の状態の違いが残らない BE のブロックでは if も unless も失敗し、対応表にない Java のブロックには一致しない";
const BLOCK_TAG_AMBIGUOUS_REMEDY = "JSON レポートの error で該当するブロックと状態を確認し、仕掛けがそのブロックを調べる場合は Java 側でタグの中身・条件の状態・使うブロックのどれかを変える";

/** 分野ごとの規則。上から順に当てはめ、日本語の理由は分野の汎用コードで受ける。 */
export const RULES: Record<WarningArea, Rule[]> = {
  rewrite: [],
  item: [],
  game_rule: [], // ゲームルールの問題には変換時にコードを付ける。
  world_setting: [],
  dimension: [], world_file: [], // コードは警告を作るときに付ける。
  command_block: [
    { code: "CMD_GRAMMAR_UNAVAILABLE", pattern: /^DataVersion .* の文法がない/, message: "ワールドの版のコマンド文法がなく、コマンドを書き換えていない", remedy: GRAMMAR_REMEDY },
    versionUpgrade,
    { code: "CMD_MANNEQUIN_NBT", pattern: /^mannequin /, message: "mannequin の姿勢または装備の一部を近似する" },
    { code: "CMD_SUMMON_NBT", pattern: /^summon NBT 未対応キー:/, message: "召喚の NBT の一部のキーを再現しない" },
    { code: "CMD_SUMMON_NBT_APPROXIMATED", pattern: /^summon NBT 近似キー:/, message: "召喚の NBT の一部のキー（体力など）を BE の範囲に合わせて近似する" },
    { code: "CMD_SUMMON_INVALID", pattern: new RegExp(`^(?:${Object.values(summonShapeErrors).join("|")})$`), message: "召喚の NBT の形を読み取れない（空または 256 文字以上のタグ、数値 2 個でない Rotation など）。命令は失敗し、召喚されない", remedy: "Java 側で、空のタグや長すぎるタグを消し、Rotation を数値 2 個にする" },
    { code: "CMD_SUMMON_BOAT", pattern: new RegExp(`^${boatWarning}$`), message: "召喚するボートの木の種類を再現せず、オークのボートにする" },
    // 表示エンティティの召喚（core の features/entity/rewrite.ts と display.ts の displayWarnings、#461・#714）
    { code: "CMD_DISPLAY_RUNTIME", pattern: /^display summon uses runtime initialization$/, message: "表示エンティティの召喚は BE のコマンド 1 個に書き換えず、ランタイムで初期化する", remedy: "チェーンの警告を確認し、チェーンをランタイムで実行できる形にする" },
    { code: "CMD_DISPLAY_TEXT_APPROXIMATED", pattern: /^display: TextPrimitive approximates /, message: "text_display の見た目は BE の文字表示で近似する（静的な文字・背景・奥行き・回転・均一な拡大）。不透明度・文字揃え・折り返し・四元数の回転・不均一な拡大・向き付きのビルボードは異なり、表示数の上限で描画されないことがある" },
    { code: "CMD_DISPLAY_APPROXIMATED", pattern: /^display: /, message: "表示エンティティの NBT は型を保って保持するが、補間・明るさ・影・カリング・Java の文字の配置は再現しない" },
    { code: "CMD_ITEM_APPEARANCE", pattern: /^アイテムの見た目: /, message: ITEM_APPEARANCE, remedy: ITEM_LOSS_REMEDY },
    { code: "CMD_ITEM_EFFECT", pattern: /^アイテムの効果: /, message: ITEM_EFFECT, remedy: ITEM_LOSS_REMEDY },
    { code: "CMD_BOSSBAR_DISPLAY", pattern: new RegExp(`^${bossbarDisplayLoss}$`), message: BOSSBAR_DISPLAY, remedy: BOSSBAR_REMEDY },
    { code: "CMD_SPECTATE_VIEW", pattern: new RegExp(`^${spectateViewLoss}$`), message: SPECTATE_VIEW, remedy: SPECTATE_REMEDY },
    { code: "CMD_ATTRIBUTE", pattern: ATTRIBUTE_LOSS, message: ATTRIBUTE, remedy: ATTRIBUTE_REMEDY },
    { code: "CMD_DAMAGE_TYPE", pattern: new RegExp(`^${damageTypeUnsupported}`), message: "damage に、BE に対応のないデータパック独自のダメージ種別を指定している" },
    { code: "CMD_DAMAGE_CAUSE", pattern: new RegExp(`^${damageCauseLoss}`), message: DAMAGE_CAUSE, remedy: DAMAGE_REMEDY },
    { code: "CMD_GAME_RULE", pattern: /^gamerule \S+: .*値は受け取るが、BE の動作は変わらない$/, message: "gamerule が、BE に対応する設定のないルールを変えている。コマンドは Java と同じく成功するが、BE の動作は変わらない", remedy: "違いが困る場合は、詳細の理由を確認する" },
    { code: "CMD_SIGN_UNSUPPORTED", pattern: /^看板の配置を変換できない/, message: "看板の配置を変換できない" },
    ...recipeRules("CMD"),
    { code: "CMD_NOT_NATIVE", pattern: JAPANESE, message: "BE のコマンド 1 個に書き換えられない" },
  ],
  chain: [
    { code: "CHAIN_SHAPE", pattern: /^チェーンの構成が未対応/, message: "チェーンのつながり方（分岐・合流・ループなど）に未対応のものがある", remedy: "Java 側でチェーンを一本道につなぎ直せるか確かめる" },
    { code: "CHAIN_DELEGATED_RESULT", pattern: /^BE に任せた命令の結果の値/, message: "BE に任せた命令の結果の値を後ろの命令が使う。BE では成否の数しか得られない", remedy: "Java 側で、命令の結果の値ではなく成否（execute store success や条件付きブロック）を使う形にする" },
    { code: "CHAIN_MACRO_RESULT", pattern: /^マクロ命令が、BE に任せた命令の結果の値を execute store result で使う/, message: "コマンドブロックから呼ぶ関数のマクロの行が、BE に任せた命令の結果の値を execute store result で使う。BE では成否の数しか得られないため、チェーンから呼ぶとこの行は失敗し得る。ほかの行は動く", remedy: "Java 側で、結果の値ではなく成否（execute store success）を使うか、対象を 1 体に決める（limit=1 など）" },
    { code: "CHAIN_MACRO_CALL_RESULT", pattern: /^マクロ命令が、値で決まる関数の結果を execute store result で使う/, message: "コマンドブロックから呼ぶ関数のマクロの行が、マクロの値で決まる関数の結果を execute store result で使う。その関数が BE に任せた命令の結果を return run で返すと、Java と違う値になる", remedy: "呼ぶ関数が、return run で BE に任せる命令（title など）の結果を返していないか確かめる" },
    { code: "CHAIN_RUNTIME_PACK", pattern: /^ランタイムパック/, message: "ランタイムパックを作れず、チェーンをランタイムで実行できない" },
    { code: "CHAIN_DIMENSION", pattern: /^ランタイムで未対応のディメンション/, message: "カスタムディメンションのチェーンはランタイムで実行できない" },
    { code: "CHAIN_CONDITIONAL", pattern: /^条件付きブロックが/, message: "条件付きブロックが、ランタイムで再現できない成否を参照する" },
    { code: "CHAIN_FUNCTION", pattern: /^(呼び出し先の|関数呼び出しが)/, message: "呼び出す関数を静的に判定できない" },
    { code: "CHAIN_EXECUTE_TARGET", pattern: /^unsupported execute on target \(stable Script API\)$/, message: `チェーンの ${CLICK_TARGET}`, remedy: CLICK_TARGET_REMEDY },
    { code: "CHAIN_EXECUTE_ATTACKER", pattern: /^unsupported execute on attacker \(stable Script API\)$/, message: `チェーンの ${CLICK_ATTACKER}`, remedy: CLICK_ATTACKER_REMEDY },
    { code: "CHAIN_EXECUTE_DIMENSION", pattern: /^unsupported dimension: /, message: "BE にないカスタムディメンションを execute in で指定している", remedy: CUSTOM_DIMENSION_REMEDY },
    { code: "CHAIN_ENTITY_EQUIPMENT_TARGET", pattern: EQUIPMENT_TARGET, message: `チェーンの ${EQUIPMENT_TARGET_MESSAGE}`, remedy: EQUIPMENT_TARGET_REMEDY },
    { code: "CHAIN_FRAME_ITEM_TYPE", pattern: FRAME_ITEM_TYPE, message: `チェーンが、${FRAME_ITEM_TYPE_MESSAGE}`, remedy: FRAME_ITEM_TYPE_REMEDY },
    { code: "CHAIN_DROPPED_ITEM_REPLACED", pattern: ITEM_WRITE, message: `チェーンの${ITEM_WRITE_MESSAGE}`, remedy: ITEM_WRITE_REMEDY },
    { code: "CHAIN_DROPPED_ITEM_NBT", pattern: WHOLE_ITEM, message: `チェーンの${WHOLE_ITEM_MESSAGE}`, remedy: WHOLE_ITEM_REMEDY },
    { code: "CHAIN_SELECTOR_NAME_TARGET", pattern: SELECTOR_NAME_TARGET, message: `チェーンの${SELECTOR_NAME_TARGET_MESSAGE}`, remedy: SELECTOR_NAME_TARGET_REMEDY },
    { code: "CHAIN_FRAME_SELECTOR", pattern: FRAME_SELECTOR, message: `チェーンの${FRAME_SELECTOR_MESSAGE}`, remedy: FRAME_SELECTOR_REMEDY },
    { code: "CHAIN_BLOCK_TAG", pattern: BLOCK_TAG, message: "チェーンの execute if|unless block のブロックタグ（#…）が Java で定義されていないか、変換時に読み取れない", remedy: BLOCK_TAG_REMEDY },
    { code: "CHAIN_BLOCK_STATE_LOST", pattern: BLOCK_STATE, message: `チェーンの${BLOCK_STATE_MESSAGE}`, remedy: BLOCK_STATE_REMEDY },
    { code: "CHAIN_BLOCK_TAG_AMBIGUOUS", pattern: BLOCK_TAG_AMBIGUOUS, message: `チェーンの${BLOCK_TAG_AMBIGUOUS_MESSAGE}`, remedy: BLOCK_TAG_AMBIGUOUS_REMEDY },
    { code: "CHAIN_ENTITY_NBT", pattern: /^unsupported entity NBT: /, message: "エンティティの NBT の読み書きのうち、ランタイムで未対応の形を使う" },
    { code: "CHAIN_BLOCK_NBT", pattern: /^unsupported block NBT: /, message: "ブロック NBT の読み書き・条件・格納（storage への from block を含む）のうち、ランタイムで未対応の形を使う。対応するのは容器の Items と lock、飾り壺の item（読むだけ）、動いているピストンの値（条件だけ。blockState は種類だけ）、LOAD ストラクチャーブロックの name だけ" },
    ...runtimeCommandRules("CHAIN", "BE に任せるとランタイムの状態とずれるため任せない"),
    { code: "CHAIN_RUNTIME_COMMAND", pattern: /^unsupported runtime command: /, message: "ランタイムだけが扱うコマンド（スコア、storage、schedule、進捗、ディスプレイ）の未対応の形を使う。BE に任せるとランタイムの状態とずれるため任せない" },
    { code: "CHAIN_GRAMMAR_UNAVAILABLE", pattern: /^DataVersion .* の文法がない/, message: "ワールドの版のコマンド文法がなく、チェーンを振り分けていない", remedy: GRAMMAR_REMEDY },
    versionUpgrade,
    { code: "CHAIN_UNSUPPORTED", pattern: JAPANESE, message: "チェーンの命令にランタイム・BE のどちらでも実行できないものがある" },
  ],
  datapack: [
    { code: "DP_SCORE_DISPLAY", pattern: /^score display approximated$/, message: "スコアの別名は表示に反映せず、元の保持者名と数値を使う" },
    { code: "DP_BOSSBAR_DISPLAY", pattern: /^bossbar display approximated$/, message: `関数の ${BOSSBAR_DISPLAY}`, remedy: BOSSBAR_REMEDY },
    { code: "DP_COPPER_GOLEM_STOP", pattern: /^copper golem stop approximated$/, message: `関数の行の ${GOLEM_STOP}`, remedy: GOLEM_STOP_REMEDY },
    { code: "DP_SPECTATE_VIEW", pattern: /^spectator view approximated$/, message: `関数の ${SPECTATE_VIEW}`, remedy: SPECTATE_REMEDY },
    { code: "DP_ATTRIBUTE", pattern: /^attribute without effect$/, message: `関数の ${ATTRIBUTE}`, remedy: ATTRIBUTE_REMEDY },
    { code: "DP_DAMAGE_CAUSE", pattern: /^damage cause approximated$/, message: `関数の ${DAMAGE_CAUSE}`, remedy: DAMAGE_REMEDY },
    { code: "DP_GAME_RULE", pattern: /^game rule without effect$/, message: "関数の gamerule の行が、BE に対応する設定のないルールを変えている。行は Java と同じく成功するが、BE の動作は変わらない", remedy: "違いが困る場合は、JSON レポートの error で内容を確認する" },
    { code: "DP_PREDICATE_UNSUPPORTED", pattern: /^predicate unsupported$/, message: "predicate に評価できない条件がある", remedy: "JSON レポートの理由を確認し、対応する条件へ変更する" },
    { code: "DP_LOOT_TABLE", pattern: /^loot table unsupported$/, message: "ルートテーブルに再現できない部分がある。未対応の修飾子は適用せずにアイテムを渡し、未対応の項目・条件・抽選回数・参照に当たった loot コマンドと LootTable の設定は失敗する", remedy: "JSON レポートの error で該当する項目を確認し、Java 側で対応する修飾子（set_count・set_components・set_name・set_lore・set_custom_data）だけの定義に変える" },
    { code: "DP_LOOT_COMMAND", pattern: /^loot command unsupported$/, message: "関数の loot コマンドを再現できない。この行は実行時に失敗する", remedy: "Java 側で、データパックのルートテーブルを使う loot … loot <テーブル> の形に変えるか、give・item replace・summon item に置き換える" },
    { code: "DP_LOOT_OVERRIDE", pattern: /^vanilla loot table override limited$/, message: "バニラのルートテーブルの置き換えは loot コマンドと、関数で容器に LootTable を設定する行からだけ使う。BE のブロックの破壊・モブ・釣り・容器の中身は変わらない", remedy: "Java 側で、中身を変えたい容器には、あらかじめアイテムを入れておく" },
    { code: "DP_BUILTIN_PACK", pattern: /^builtin pack not bundled$/, message: "Java 組み込みのデータパック（実験的機能など）は同梱しない" },
    { code: "DP_OVERLAY", pattern: /^(overlay selection unavailable|invalid overlay)$/, message: "pack.mcmeta のオーバーレイを選べず、オーバーレイの中身を使っていない", remedy: "Java 側で overlays の directory と formats を確かめる" },
    { code: "DP_FILTER", pattern: /^pack filter unsupported$/, message: "pack.mcmeta の filter.block によるリソースの遮断を再現できない。進捗・クラフト・ドロップなどの動作が Java と異なる場合がある", remedy: "対象パターンを確認し、影響を受ける進行条件やクラフト・ドロップの制限を BE で確認し、必要に応じて調整する" },
    { code: "DP_PACK_FORMAT", pattern: /^invalid pack format$/, message: "pack.mcmeta の pack_format を読み取れず、パックの関数・タグ・進捗・predicate を読んでいない", remedy: "Java 側で pack.mcmeta の pack_format（または min_format・max_format）を確かめる" },
    { code: "DP_GRAMMAR_UNAVAILABLE", pattern: /^unavailable$/, message: "パックの版に合うコマンド文法がなく、パックの関数・タグ・進捗・predicate を読んでいない", remedy: GRAMMAR_REMEDY },
    { code: "DP_GRAMMAR_AMBIGUOUS", pattern: /^ambiguous$/, message: "pack_format だけでは文法の版が一つに決まらず、パックの関数・タグ・進捗・predicate を読んでいない" },
    { code: "DP_ADVANCEMENT_JSON", pattern: /^invalid advancement definition$/, message: "進捗の定義を読み取れず同梱していない", remedy: "Java 側で進捗の基準・達成条件・親・報酬関数の書式を確かめる" },
    { code: "DP_CLICK_EVENT", pattern: /^click event unsupported$/, message: "クリック操作を再現できない", remedy: "JSON レポートで操作と命令を確認する" },
    { code: "DP_ADVANCEMENT_TRIGGER", pattern: /^advancement trigger unsupported$/, message: "進捗の自動達成条件に未対応の項目があり、この基準は自動達成しない", remedy: "JSON レポートで基準名と未対応条件を確認する" },
    { code: "DP_ADVANCEMENT_TRIGGER_APPROXIMATED", pattern: /^advancement trigger approximated$/, message: "在庫の進捗は装備だけの変更を検知せず、装備とプレイヤー条件は後の在庫イベント処理時に取得する", remedy: "装備だけの変更や同 tick 中の位置変更に依存する場合は動作を確認する" },
    { code: "DP_ADVANCEMENT_ITEM_COMPONENTS", pattern: /^advancement item components approximated$/, message: "進捗のアイテム成分の条件は、ランタイムが成分を保存できたアイテムだけが満たす", remedy: "JSON レポートで基準名を確認し、対象のアイテムを渡す命令の警告も確認する。変換前から容器・書見台・額縁に入っていたアイテムのデータは移る。移せなかったものは ITEM_CUSTOM_DATA_LOST に出る" },
    { code: "DP_TAG_JSON", pattern: /^invalid tag JSON$/, message: "関数タグの JSON を読み取れない", remedy: "Java 側でタグの JSON の書式を直す" },
    { code: "DP_ENTITY_TYPE_TAG_JSON", pattern: /^invalid entity type tag JSON$/, message: "エンティティ種別タグの JSON を読み取れない", remedy: "Java 側でタグの JSON の書式を直す" },
    { code: "DP_ENTITY_TYPE_TAG_UNAVAILABLE", pattern: /^entity type tags unavailable$/, message: "変換元の Java 版のエンティティ種別タグを読み取れない", remedy: "変換元と同じ Java 版のサーバーとレポートを準備する" },
    { code: "DP_ENTITY_TYPE_TAG_UNLOADED", pattern: /^entity type tag (?:not loaded|cycle)$/, message: "エンティティ種別タグに読み込めない参照がある", remedy: "Java 側でタグの必須参照と入れ子を確認する" },
    { code: "DP_FUNCTION_OMITTED", pattern: /^called function omitted$/, message: "関数の行が、変換から除外した関数を呼ぶ。Java では動く場合があるが、変換後はこの行だけが失敗し、関数の残りは動く", remedy: "JSON レポートの error で呼び出し先を確認し、その関数の除外理由（関数の行の警告）を解消する" },
    { code: "DP_FUNCTION_MISSING", pattern: /^called function missing$/, message: "関数の行が、どのデータパックにもない関数を呼ぶ。Java と同じく、この行だけが失敗し、関数の残りは動く", remedy: "元の作品で使っていない行なら不要。必要なら、JSON レポートの error の関数を Java 側で用意する" },
    { code: "DP_TAG_ENTRY_OMITTED", pattern: /^function tag entry omitted$/, message: "関数タグが変換から除外した関数を含む。変換後はその関数を除いたタグの残りだけを呼ぶ", remedy: "同じパックの除外理由（関数の行の警告）を解消する" },
    { code: "DP_TAG_NOT_LOADED", pattern: /^function tag not loaded$/, message: "関数タグが存在しない関数・タグを必須で参照しており、Java と同じくこのタグを読み込まない", remedy: "Java 側で参照先の関数を用意するか、参照を {\"id\": …, \"required\": false} にする" },
    { code: "DP_TAG_CYCLE", pattern: /^function tag cycle$/, message: "関数タグが循環して参照しており、ランタイムを初期化できない", remedy: "Java 側でタグの循環を解く" },
    { code: "DP_PARSE_FAILED", pattern: /^command parse failed$/, message: "パックの版のコマンドとして読めない行があり、この関数を同梱していない", remedy: "Java 側でこの行が対象の版で動くか確かめる" },
    { code: "DP_LINE_CONTINUATION_EOF", pattern: /^line continuation at end of file$/, message: "最終行が行末の \\ で終わり、Java でもこの関数は読み込まれない", remedy: "Java 側で最終行の行末の \\ を消す" },
    { code: "DP_MACRO_PLACEHOLDER", pattern: /^invalid macro placeholder$/, message: "マクロ行の $(…) の書き方が正しくない", remedy: "Java 側で $(名前) の書き方を直す" },
    { code: "DP_MACRO_SHAPE", pattern: /^(macro hole can change command shape|macro values produce different command shapes|cannot determine fixed command shape)/, message: "マクロの値によってコマンドの形が変わり得るため、事前に変換できない", remedy: "Java 側でマクロの値がコマンド名やサブコマンドを変えないようにする" },
    { code: "DP_MACRO_BOUNDARY", pattern: /^(macro hole crosses an argument boundary|macro values produce different argument boundaries|macro value changes argument boundaries)/, message: "マクロの値が引数の区切りをまたぐため、事前に変換できない", remedy: "Java 側でマクロの値を引数 1 個の中に収める" },
    { code: "DP_MANNEQUIN_NBT", pattern: /^mannequin NBT approximated$/, message: "mannequin の姿勢または装備の一部を近似する" },
    { code: "DP_SUMMON_NBT", pattern: /^summon NBT approximated$/, message: "召喚の NBT の一部のキーを再現しない" },
    { code: "DP_SIGN_APPROXIMATED", pattern: /^sign text approximated$/, message: "看板の文の一部を近似または省略した" },
    { code: "DP_CONTAINER_APPROXIMATED", pattern: /^container NBT approximated$/, message: "容器の中身の一部を近似または省略した", remedy: "JSON レポートの error で該当する項目を確認する" },
    { code: "DP_ENTITY_NBT_SELECTOR", pattern: /^entity NBT selector unsupported$/, message: "関数の行に未対応のエンティティ NBT セレクタがある。この行は実行時に失敗する" },
    { code: "DP_SELECTOR_ARGUMENT", pattern: /^selector argument unsupported$/, message: "関数の行の execute に、ランタイムが対応していないセレクタ引数がある。関数は同梱したが、この行は実行時に失敗する", remedy: "JSON レポートの error で該当する引数名を確認し、Java 側で別の引数に書き換える" },
    { code: "DP_BLOCK_TAG", pattern: /^block tag condition unsupported$/, message: "関数の行の execute if|unless block のブロックタグ（#…）が Java で定義されていないか、変換時に読み取れない。関数は同梱したが、この行は実行時に失敗する（Java 1.21.2 以降は、定義されていないタグを使う関数を丸ごと読み込まない）", remedy: BLOCK_TAG_REMEDY },
    { code: "DP_BLOCK_STATE_LOST", pattern: /^block state condition ambiguous$/, message: `関数の行の${BLOCK_STATE_MESSAGE}`, remedy: BLOCK_STATE_REMEDY },
    { code: "DP_BLOCK_TAG_AMBIGUOUS", pattern: /^block tag condition ambiguous$/, message: `関数の行の${BLOCK_TAG_AMBIGUOUS_MESSAGE}`, remedy: BLOCK_TAG_AMBIGUOUS_REMEDY },
    { code: "DP_BLOCK_TAG_JSON", pattern: /^invalid block tag JSON$/, message: "ブロックタグの JSON を読み取れない", remedy: "Java 側でタグの JSON の書式を直す" },
    { code: "DP_EXECUTE_STEP", pattern: /^execute step unsupported$/, message: "関数の行に、ランタイムが対応していない execute のサブコマンドがある。関数は同梱したが、この行は実行時に失敗する", remedy: "JSON レポートの error で該当するサブコマンドを確認する" },
    { code: "DP_ENTITY_EQUIPMENT_TARGET", pattern: /^entity equipment target unchecked$/, message: `関数の行の ${EQUIPMENT_TARGET_MESSAGE}`, remedy: EQUIPMENT_TARGET_REMEDY },
    { code: "DP_FRAME_ITEM_TYPE", pattern: /^frame item type limited$/, message: `関数の行が、${FRAME_ITEM_TYPE_MESSAGE}`, remedy: FRAME_ITEM_TYPE_REMEDY },
    { code: "DP_DROPPED_ITEM_REPLACED", pattern: /^dropped item replaced$/, message: `関数の行の${ITEM_WRITE_MESSAGE}`, remedy: ITEM_WRITE_REMEDY },
    { code: "DP_DROPPED_ITEM_NBT", pattern: /^dropped item NBT partial$/, message: `関数の行の${WHOLE_ITEM_MESSAGE}`, remedy: WHOLE_ITEM_REMEDY },
    { code: "DP_SELECTOR_NAME_TARGET", pattern: /^selector name unchecked$/, message: `関数の行の${SELECTOR_NAME_TARGET_MESSAGE}`, remedy: SELECTOR_NAME_TARGET_REMEDY },
    { code: "DP_FRAME_SELECTOR", pattern: /^selector frame unchecked$/, message: `関数の行の${FRAME_SELECTOR_MESSAGE}`, remedy: FRAME_SELECTOR_REMEDY },
    { code: "DP_ENTITY_NBT", pattern: /^entity NBT unsupported$/, message: "関数の行に、ランタイムが対応していないエンティティ NBT の条件・格納・操作がある。関数は同梱したが、この行は実行時に失敗する", remedy: "JSON レポートの error で該当する NBT パスを確認する" },
    { code: "DP_BLOCK_NBT", pattern: /^block NBT unsupported$/, message: "関数の行に、ランタイムが対応していないブロック NBT の読み書き・条件・格納がある。対応するのは容器の Items と lock、飾り壺の item（読むだけ）、動いているピストンの値（条件だけ。blockState は種類だけ）、LOAD ストラクチャーブロックの name、データパックのルートテーブルを LootTable に設定する行だけ。関数は同梱したが、この行は実行時に失敗する", remedy: "JSON レポートの error で該当する NBT パス・アイテム・コンポーネントを確認する" },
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
    functionVersionUpgrade,
    { code: "DP_UNSUPPORTED", pattern: JAPANESE, message: "関数の行を変換できず、この関数を同梱していない" },
  ],
  entity: [
    { code: "ENTITY_PASSENGER", pattern: /^乗客の再配置は未対応/, message: "乗り物に乗ったエンティティは再配置しない（表示エンティティに乗った mob 1 体を除く）" },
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
    { code: "ENTITY_CHUNKER_TAGS", pattern: /^Chunker に渡した絵画のタグ/, message: "変換後の BE で同じ位置・向き・絵柄の絵画が見つからなかった絵画のタグは BE に移らず、tag= で選ぶコマンドの対象にならない" },
    { code: "ENTITY_FRAME_UNREADABLE", pattern: /^額縁の位置・向きを読み取れないか/, message: "保存された額縁の位置・向きを読み取れないか UUID が重複しているため、タグと名前が BE に移らず、コマンドで選べない", remedy: "Java 側で同じ位置に額縁を作り直す" },
    { code: "ENTITY_FRAME_ITEM", pattern: /^額縁の中の /, message: "保存された額縁の中のアイテムに一意に対応する BE のアイテム ID がなく、コマンドの条件とデータの読み取りに使えない" },
    { code: "ENTITY_CHUNKER_PAINTING_NAME", pattern: /^Chunker に渡した絵画の名前/, message: "保存された絵画の名前（CustomName）は BE に移らない" },
    { code: "ENTITY_NO_POSITION", pattern: /^位置を読み取れない$/, message: "保存データから位置を読み取れない" },
    { code: "ENTITY_DUPLICATE_UUID", pattern: /^同じ UUID/, message: "同じ UUID のエンティティが複数保存されている", remedy: "Java 側で重複したエンティティを 1 体にする" },
    { code: "ENTITY_NAME", pattern: /^(旧版の名前|名前の|翻訳・スコア等の動的テキスト|テキストの|score の対象)/, message: "名前（CustomName）の一部を再現できない" },
    { code: "ENTITY_TAG", pattern: /^空または長すぎるタグ/, message: "空または 256 文字以上のタグを省いた" },
    { code: "ENTITY_INVISIBLE", pattern: /^この種類の透明化は未対応$/, message: "この種類の透明化（Invisible）は再現しない" },
    { code: "ENTITY_VILLAGER", pattern: /^(職業に対応する|取引レベル|.+ の服装を)/, message: "村人の職業・レベル・服装の一部を再現しない" },
    { code: "ENTITY_EQUIPMENT", pattern: /のスロットまたはデータ値は未対応$|アイテム ID がない$|の追加データを省略$|^equipment: expected a compound$/, message: "装備の一部（スロット、アイテム ID、データ値、追加データ）を再現しない" },
    ...initialStateRules,
    ...mannequinRules,
    { code: "ENTITY_SCALE", pattern: /^大きさ（scale 属性）の復元は未対応/, message: "保存された大きさ（scale 属性）を引き継がず、BE の標準の大きさで再配置する" },
    { code: "ENTITY_LOOT_TABLE", pattern: /^中身のルートテーブルの復元は未対応/, message: "チェスト付きトロッコなどの中身のルートテーブル（LootTable）を引き継がず、開けたときに入るはずの中身は入らない" },
    { code: "ENTITY_CUSHION", pattern: /^クッションの(?:色|設置座標)の復元は未対応/, message: "クッションの色（color）・設置座標（block_pos）を引き継がない" },
    { code: "ENTITY_BOAT_TYPE", pattern: /^ボートの木材の復元は未対応/, message: "ボートの木材の種類（Type）を引き継がず、BE の既定のボートで再配置する" },
    { code: "ENTITY_VARIANT", pattern: /^模様・品種の復元は未対応/, message: "模様・毛色・品種（variant・Variant・Type・RabbitType・パンダの遺伝子）を引き継がない" },
    { code: "ENTITY_SOUND_VARIANT", pattern: /^鳴き声の種類の復元は未対応/, message: "鳴き声の種類（sound_variant）を引き継がない" },
    { code: "ENTITY_COLOR", pattern: /^体・首輪の色の復元は未対応/, message: "体や首輪の色（Color・CollarColor）を引き継がない" },
    { code: "ENTITY_SIZE", pattern: /^大きさの種類の復元は未対応/, message: "スライム・ファントム・サケなどの大きさ（Size・size・type）を引き継がない" },
    { code: "ENTITY_LOOK_STATE", pattern: /^個体の状態の復元は未対応/, message: "見た目や挙動に関わる個体の状態（毛刈り・鞍・発光・お座り・飼いならし・チェスト・帯電など）を引き継がない" },
    { code: "ENTITY_FIELD_NOT_RESTORED", pattern: /^保存値の復元は未対応$/, message: "この保存値は再現しない" },
    { code: "ENTITY_FIELD", pattern: JAPANESE, message: "エンティティの属性の一部を再現しない" },
  ],
  score: [
    { code: "SCORE_DISPLAY", pattern: /表示名|表示スロット/, message: "保存されたスコア表示の一部を再現しない" },
    { code: "SCORE_ENTITY_CHUNKER", pattern: /^Chunker に渡した額縁・絵画のスコア/, message: "保存された絵画（と、位置・向きを読み取れない額縁）が持つスコアは、地形変換器が変換した BE の絵画・額縁に結び付けられず、移さない" },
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
    { code: "SIGN_CLICK_BLOCK_TAG", pattern: BLOCK_TAG, message: "看板のクリック命令の execute if|unless block のブロックタグ（#…）が Java で定義されていないか、変換時に読み取れない", remedy: BLOCK_TAG_REMEDY },
    { code: "SIGN_CLICK_BLOCK_STATE_LOST", pattern: BLOCK_STATE, message: `看板のクリック命令の${BLOCK_STATE_MESSAGE}`, remedy: BLOCK_STATE_REMEDY },
    { code: "SIGN_CLICK_BLOCK_TAG_AMBIGUOUS", pattern: BLOCK_TAG_AMBIGUOUS, message: `看板のクリック命令の${BLOCK_TAG_AMBIGUOUS_MESSAGE}`, remedy: BLOCK_TAG_AMBIGUOUS_REMEDY },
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
