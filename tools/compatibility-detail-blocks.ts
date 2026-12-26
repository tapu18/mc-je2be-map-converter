// The generated tables of docs/compatibility (#744). Support is decided by running the product's own capability checks
// on synthetic inputs, so a table changes when the code does. The Japanese labels and notes are written here.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  bedrockEntityType, compileSignClicks, isSpecialSummon, summonBoat, displayTypes, gameRules, initialEntityKeys, nbt, noAiTypes, parseSnbt, predicateProblems, readAdvancementDefinition,
  readPredicate, rewriteCommand, runtimeConditions, runtimeTriggers, UNSUMMONABLE, writeNbt, type RewriteContext,
} from "@je2be/core";
import { collectDatapacks, GEYSER_SOURCE, reportCodes, WARNING_AREAS, type WarningArea } from "@je2be/converter";
import { virtualEntityKeys } from "../packages/core/src/features/entity_nbt/virtual.ts";
import { eventCriteria } from "../packages/core/src/runtime/scores.ts";
import { commandForms, executeForms, reasonsText, type FormRow } from "./compatibility-forms.ts";
import { runtimeCommandCoverage } from "./runtime-coverage.ts";

export interface DetailInput {
  context: RewriteContext;
  /** Directory of the Java reports. */
  reports: string;
  java: { version: string; dataVersion: number };
  bedrock: string;
}

const code = (text: string) => text.includes("`") ? `\`\` ${text} \`\`` : `\`${text}\``;
const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("\n", " ");
const table = (head: string[], rows: string[][]) => [
  `| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map(row => `| ${row.map(cell).join(" | ")} |`),
].join("\n");
const short = (id: string) => id.replace(/^minecraft:/, "");
const list = (ids: readonly string[]) => ids.map(id => code(short(id))).join("、") || "なし";
const mark = (ok: boolean) => ok ? "○" : "×";
const states = { yes: "○", some: "△", no: "×" } as const;

// --- commands ---

/** Limits that the form judgement cannot show, because it does not look at the world. Keys must be existing forms. */
const formNotes: Record<string, string> = {
  "execute store (result|success) block <target> <path> (byte|double|float|int|long|short) <scale>": "看板のワックス状態（`is_waxed`）と容器の `Items` だけ",
  "clear <targets> <item> …": "`execute store result` と `return run` が読む除去数・所持数（上限 0）は Java と同じ。カーソルと 2x2 クラフト欄のアイテムは数えない",
  "execute (if|unless) dimension <dimension>": "カスタムディメンションは BE にないため、`if` は常に不成立",
  "execute (if|unless) predicate <predicate>": "条件の JSON をコマンドに直接書く形は未対応。データパックの ID で指定する",
  "fill <from> <to> <block> (destroy|hollow|keep|outline)": "`hollow` と `outline` は 32,768 ブロックまでで、変更数を読むと 1 になる。`destroy` と `keep` は 32,768 ブロックを超えるとランタイムが分割して実行する",
  "fill <from> <to> <block> replace <filter>": "条件が複数の BE の ID に分かれるブロック（`light`、ハーフブロックなど）とブロックタグ（`#<タグ>`）は、ランタイムが ID ごとに `fill` を実行する。`execute store result` と `return run` が読む変更数は Java と同じ",
  "forceload add <from> …": "1 回 100 チャンク未満、全体で 10 領域まで",
  "random (roll|value) <range>": "値の並びは Java と違う。`roll` は英語の文を全員のチャットに出す。`value` は実行者への表示を出さない",
  "random reset *": "何もせず成功し、結果は常に 0（Java は消した乱数列の数）",
  "setblock <pos> <block>": "NBT 付きで置けるのは、文のある看板、本を載せた書見台、`Items` を持つ容器だけ",
  "time set <timemarker>": "`day`・`noon`・`night`・`midnight` だけ",
  "summon <entity> …": "NBT のキーごとの扱いは[エンティティと NBT](entities.md#召喚と保存エンティティの初期状態)",
};

function formTable(rows: readonly FormRow[], used: Set<string>): string {
  return table(["形", "判定", "実行先・制限"], rows.map(row => {
    const { form, state, note } = row;
    const extra = formNotes[form];
    if (extra) used.add(form);
    return [code(form), states[state], [note, reasonsText(row), extra].filter(Boolean).join("。")];
  }));
}

function commandBlocks(context: RewriteContext): Record<string, string> {
  const forms = commandForms(context), used = new Set<string>();
  const name = (one: typeof forms[number]) => [one.name, ...one.aliases].map(code).join("・");
  const anchor = (one: typeof forms[number]) => `[${code(one.name)}](#${one.name})${one.aliases.length ? `（別名 ${list(one.aliases)}）` : ""}`;
  const unjudged = forms.flatMap(one => one.unjudged);
  if (unjudged.length) throw new Error(`Give these forms an example argument in compatibility-forms.ts: ${unjudged.join("; ")}`);
  const blocks = {
    "command-overview": [
      `- **全部の形を受け付ける**：${forms.filter(one => one.state === "yes").map(anchor).join("、")}`,
      `- **一部の形・値だけ受け付ける**：${forms.filter(one => one.state === "some").map(anchor).join("、")}。\`execute\` は[修飾句と条件](#execute-の修飾句と条件)、\`gamerule\` は[ゲームルール](#ゲームルール)`,
      `- **どの形も受け付けない**（実行すると失敗する）：${forms.filter(one => one.state === "no").map(name).join("、")}`,
    ].join("\n"),
    "command-forms": forms.filter(one => one.state !== "no").map(one => `### ${one.name}\n\n${formTable(one.rows, used)}`).join("\n\n"),
    "score-criteria": `対応する評価基準：\`dummy\`、\`trigger\`、${list(Object.values(eventCriteria))}、\`minecraft.mined:minecraft.<ブロック>\`（下の表のブロックを除く）`,
    "execute-forms": formTable(executeForms(context), used),
  };
  const unknown = Object.keys(formNotes).filter(form => !used.has(form));
  if (unknown.length) throw new Error(`formNotes names forms that no longer exist: ${unknown.join("; ")}`);
  return blocks;
}

function selectorTable(context: RewriteContext): string {
  const options: [string, string, "a"?][] = [
    ["条件なし", ""], ["`type`", "type=pig"], ["`type`（タグ）", "type=#minecraft:skeletons"], ["`name`", "name=a"], ["`tag`", "tag=a"], ["`scores`", "scores={a=1..}"],
    ["`distance`", "distance=..5"], ["`x`・`y`・`z`", "x=1,y=2,z=3"], ["`dx`・`dy`・`dz`", "dx=1,dy=1,dz=1"], ["`x_rotation`・`y_rotation`", "x_rotation=..0"],
    ["`level`", "level=1.."], ["`gamemode`", "gamemode=survival"], ["`limit`・`sort`", "limit=1,sort=nearest"], ["`advancements`", "advancements={minecraft:story/root=true}"],
    ["`predicate`", "predicate=a:b"], ["`team`", "team=a"], ["`nbt`（`OnGround`）", "nbt={OnGround:1b}"], ["`nbt`（`fall_distance`・`FallDistance`）", "nbt={fall_distance:0d,FallDistance:0f}"], ["`nbt`（`SleepTimer`）", "nbt={SleepTimer:0s}", "a"], ["`nbt`（`data`・`BlockState`・`active_effects`）", 'nbt={data:{a:1b},BlockState:"minecraft:sand",active_effects:[{id:"minecraft:speed"}]}'], ["`nbt`（`SelectedItem`・`Item`）", 'nbt={SelectedItem:{components:{"minecraft:item_name":"a"}}}'],
    ["`nbt`（プレイヤーの `Inventory`・`equipment`）", "nbt={Inventory:[{}]}", "a"], ["`nbt`（`Tags`）", 'nbt={Tags:["a"]}'],
  ];
  const ok = (line: string) => {
    const verdict = runtimeCommandCoverage(line, context);
    if (!verdict.handled && verdict.reason === "syntax") throw new Error(`Selector probe does not parse: ${line}`);
    return mark(verdict.handled);
  };
  const notes: Record<string, string> = {
    "`team`": "所属を移していないため、誰もチームに入っていない扱いになる。`team=a` は常に不一致、`team=!a` は全員に一致する",
    "`name`": "ほかの BE コマンドでは、プレイヤー以外の名前の比べ方が異なる（警告 `CMD_SELECTOR_NAME`・`DP_SELECTOR_NAME`）。村人の職業などデータで変わる種類の名前は読めない（警告 `CHAIN_SELECTOR_NAME_TARGET`・`DP_SELECTOR_NAME_TARGET`）",
    "`dx`・`dy`・`dz`": "BE コマンドで選ぶときは、箱の面に接するだけのエンティティも選ぶことがある（警告 `CMD_SELECTOR_VOLUME_TOUCH`・`DP_SELECTOR_VOLUME_TOUCH`）",
    "`nbt`（`data`・`BlockState`・`active_effects`）": "`marker` と `interaction` の `data`、[落下ブロックの種類](entities.md#落下ブロックの-blockstate)、効果の `id` だけ",
    "`nbt`（`SelectedItem`・`Item`）": "`id`・`count` と `custom_data`・`custom_model_data`・`damage`・`enchantment_glint_override`・`item_name` を比べる",
    "`nbt`（プレイヤーの `Inventory`・`equipment`）": "`@a`・`@p`・`@r`・`@s`・`type=player` だけ。`Inventory` では `Slot` も比べられる。アイテムのキーとコンポーネントは `SelectedItem`・`Item` と同じ",
    "`predicate`": "対応する条件は[データパック](datapacks.md#predicate)",
  };
  for (const label of Object.keys(notes)) if (!options.some(([name]) => name === label)) throw new Error(`No selector row ${label}`);
  return table(["条件", "`execute as` など", "`kill`・`tag`・`effect`・`tp`", "ほかの BE コマンド（`gamemode` など）", "差"], options.map(([label, option, all = "e"]) => {
    const target = (variable: string) => `@${variable}${option ? `[${option}]` : ""}`;
    const players = ok(`gamemode survival ${target(option.startsWith("type") ? "s" : "a").replace(/^@s\[type=[^\]]*\]$/, "@a")}`);
    // The runtime accepts team= but holds no membership (#758).
    const core = ok(`execute as ${target(all)} run say a`);
    return [label, label === "`team`" && core === "○" ? "△" : core, ok(`kill ${target(all)}`), option.startsWith("type") ? "—" : players, notes[label] ?? ""];
  }));
}

function gameRuleTables(): Record<string, string> {
  const rows = [...gameRules].sort(([a], [b]) => a < b ? -1 : 1);
  return {
    "gamerules": table(["Java 26.3 の名前", "旧名", "BE の名前", "範囲"], rows.flatMap(([id, { legacy, bedrock }]) => bedrock
      ? [[code(id), code(legacy), code(bedrock.name), bedrock.type === "integer" ? `${bedrock.min}〜${bedrock.max}` : "—"]] : [])),
    "gamerules-unsupported": table(["Java 26.3 の名前", "旧名", "Java の既定値", "理由"], rows.flatMap(([id, { legacy, bedrock, javaDefault, difference }]) => bedrock
      ? [] : [[code(id), code(legacy), code(String(javaDefault)), difference ?? "BE に対応するゲームルールがない"]])),
  };
}

// --- registries ---

type Registries = Record<string, { entries: Record<string, unknown> }>;
const entriesOf = (registries: Registries, name: string): string[] => {
  const entries = Object.keys(registries[`minecraft:${name}`]?.entries ?? {}).sort();
  if (!entries.length) throw new Error(`Empty Java registry ${name}`);
  return entries;
};

function idBlocks(context: RewriteContext, registries: Registries): Record<string, string> {
  const rewritable = (command: string) => ["rewritten", "unchanged"].includes(rewriteCommand(command, context).status);
  return {
    "missing-effects": list(entriesOf(registries, "mob_effect").filter(id => !rewritable(`effect give @s ${id} 1`))),
    "missing-particles": list(entriesOf(registries, "particle_type").filter(id => !context.mappings.particle(id))),
    "missing-sounds": list(entriesOf(registries, "sound_event").filter(id => !context.mappings.sound(id))),
  };
}

// --- entities ---

const replaced = new Set(["minecraft:marker", "minecraft:interaction", "minecraft:mannequin", ...displayTypes.map(type => `minecraft:${type}`)]);
function entityTypeTable(registries: Registries): string {
  const types = entriesOf(registries, "entity_type");
  const ids = (pick: (id: string) => boolean) => list(types.filter(pick));
  return table(["扱い", "種類"], [
    ["専用の代替エンティティで召喚・再配置する", ids(id => replaced.has(id))],
    ["BE の `summon` は拒むが、ランタイムが別の方法で召喚する（[制限](#ランタイムが別の方法で召喚する種類)）。保存済みの個体は再配置しない", ids(isSpecialSummon)],
    ["オークのボートとして召喚する（オーク以外は警告あり）。セレクタの `type=` には使えず、保存済みの個体は再配置しない", ids(id => !!summonBoat(id))],
    ["BE に種類はあるが、`summon` で召喚できない", ids(id => !replaced.has(id) && !isSpecialSummon(id) && UNSUMMONABLE.has(id) && !!bedrockEntityType(id))],
    ["BE に対応する種類がない（セレクタの `type=` にも使えない）", ids(id => !replaced.has(id) && !summonBoat(id) && !bedrockEntityType(id))],
    ["召喚できる", "上記以外"],
  ]);
}

/** Known entity NBT keys with a value to write, and what the static judgement cannot show. */
const nbtKeys: Record<string, [value: string, note?: string]> = {
  Pos: ["[0d,0d,0d]"], Rotation: ["[0f,0f]"], Motion: ["[0d,0d,0d]", "絶対値が 10 を超える成分は 0 にする"], UUID: ["[I;0,0,0,0]", "変換前の個体は Java の UUID。それ以外は最初に読んだときにランタイムが割り当てる"],
  Dimension: ['"minecraft:overworld"', "プレイヤーだけ（Java と同じ）"],
  CustomName: ['"a"', "書けるのは固定の文字だけ。翻訳・スコア・セレクタを含む名前は書けない"], Tags: ['["a"]', "読み返す順序は Java でも一定しない"],
  Fire: ["20s"], OnGround: ["1b", "物理的に接地しているかを返す。`marker`・`interaction`・表示エンティティは Java と同じく接地を見ず、保存・召喚の値のまま、`tp` の後だけ `1b` になる"], Invisible: ["1b", "防具立てだけ"], NoGravity: ["1b", "防具立て・落下アイテム・落下ブロック・三叉槍・シュルカーの弾だけ"],
  data: ["{}", "`marker` と `interaction`。後者は保存個体・召喚・マクロ引数で使え、空のときはキーが消える。`nbt=` は空の `data` を、Java 26.3 と同じくないものとして比べる"], interaction: ["{}", "`interaction` だけ"], attack: ["{}", "`interaction` だけ"], width: ["1f", "`interaction` だけ。変換時にわかる大きさに限る"],
  height: ["1f", "`interaction` だけ。変換時にわかる大きさに限る"], response: ["1b", "`interaction` だけ。反応音は未確認"],
  equipment: ["{}", "装備枠を Script API で扱える種類（プレイヤー）と、防具立て・ゾンビ・スケルトン・ピグリン・村人・銅ゴーレムだけ。後者は1つのスロットを `{id:…}` で絞ってから `id`・`count` を読む形と、成分のない値の書き込みだけで、ほかの形は種類がわかれば変換時に要対応、わからなければ警告になる。読めるコンポーネントは `damage`・`enchantment_glint_override`・`item_name`・`custom_data`・`custom_model_data` で、書けるのは `damage`・`custom_data`・`custom_model_data` だけ。ほかのコンポーネントを指すパスや条件は、`Inventory`・`SelectedItem`・`Item` でも変換時に要対応になる。`mannequin` は `data merge entity` で主手のみ変更できる"], HandItems: ["[{},{}]", "旧版（1.21.4 以前）の名前。旧版のワールド・パックでは読める"],
  ArmorItems: ["[{},{},{},{}]", "旧版（1.21.4 以前）の名前。旧版のワールド・パックでは読める"],
  Inventory: ["[]", "プレイヤー（書き込み不可）・村人・ピグリンだけ"], SelectedItem: ["{}", "プレイヤーだけ"], EnderItems: ["[]", "プレイヤーだけ"], Item: ["{}", "落下アイテムと、召喚した額縁・エンティティを付けた保存済みの額縁だけ。`Item` 全体と `id`・`count`・`components` を書ける（範囲と差：[落下アイテム](#落下アイテムの中身)、[額縁](#額縁の中身)）"],
  Health: ["1f", "体力を持つ個体だけ。BE の最大体力までに収める。防具立てと落下アイテムは不可"], active_effects: ['[{id:"minecraft:speed"}]', "`nbt=` は `id` だけを比べる。BE にない効果は不可。`effect` コマンドは使える"],
  BlockState: ['"minecraft:sand"', "落下ブロックだけ。[読める個体](#落下ブロックの-blockstate)に限る"], fall_distance: ["0d", "BE で 1 tick ごとの落下距離を積算する"], FallDistance: ["0f", "Java 1.21.5 以降と同じく存在しない（読むと失敗し、`unless data` が成功する）。旧版（1.21.4 以前）のワールド・パックでは float の落下距離として読める"], SleepTimer: ["0s", "プレイヤーだけ。BE の就寝状態から tick を数える"], XpLevel: ["1", "セレクタの `level=` は使える"], Passengers: ["[]", "`execute if|unless data entity` で有無だけを調べられる（`Passengers`・`Passengers[]`・`Passengers[N]`）。乗客の中身（`Passengers[0].id` など）は不可"],
  Glowing: ["1b"], Invulnerable: ["1b", "mob だけ。防具立て・トロッコ・ボートなど、BE が被ダメージのイベントを出さない種類は不可"], Silent: ["1b"], NoAI: ["1b", "歩くモブの一部（召喚・再配置の初期状態と同じ種類）だけ。移動の速さを 0 にしてその場に止め、消すか 0 にすると元の速さに戻す。BE では止めた個体も向きを変える。種類は `type=` と、その種類だけが持つタグから判断し、確かめられない行には警告を出す。銅ゴーレムは、納品を始めた後に止めると BE は納品を終える"], weather_state: ['"exposed"', "`copper_golem` だけに効く（Java と同じ）。`oxidized` にすると像になり、ほかの段階に戻すと止まる。像になるまでの時間は個体ごとに違う"], PersistenceRequired: ["1b", "召喚・再配置のときだけ反映する"], CanPickUpLoot: ["1b"], DeathLootTable: ['"a:b"'], Fixed: ["1b"], FromBucket: ["1b"],
  IsImmuneToZombification: ["1b"], CanBreakDoors: ["1b"], Sitting: ["1b"], Small: ["1b"], ShowArms: ["1b"], Pose: ["{}", "防具立ての関節の角度"], pose: ['"standing"', "`mannequin` の `standing` と `crouching`。ほかの姿勢は立位に近似する"], Age: ["0", "落下アイテムと、幼体のある mob だけ。幼体と成体を切り替えられない種類（`skeleton_horse`・`zombie_horse`・`wandering_trader`）と、書く前から幼体だった個体の読み出しは不可"], Marker: ["1b"], Offers: ["{}"], Owner: ["[I;0,0,0,0]", "投射物・落下アイテム・オオカミ・ネコ・オウムだけ。飼い慣らした後の変更と解除は不可"], Thrower: ["[I;0,0,0,0]", "落下アイテムだけ。`execute on origin` に反映する"],
  PickupDelay: ["0", "落下アイテムだけ。読めるのは書いた後。BE 固有の拾得遅延が残っている間は、短くしても拾えない"],
  variant: ['"minecraft:kebab"', "LOAD ストラクチャーブロックが置いた絵画だけ。書くと同じ基準のブロックに新しい絵画を置き直し、タグ・名前・スコアを引き継ぐ。壁か空きが足りない絵柄は、次の tick に元の絵柄へ戻る（Java は最大 100 tick ほど残ってから落ちる）。ほかの種類の `variant` は実行時に失敗する"],
  facing: ["0b", "LOAD ストラクチャーブロックが置いた絵画だけ。書き込みは不可"],
};
const displayKeys = new Set<string>();
// Internal keys (je2be:*) are reached only through the normalization of older sources.
for (const key of virtualEntityKeys) if (!nbtKeys[key] && !key.startsWith("je2be:")) displayKeys.add(key);

function nbtTable(context: RewriteContext): string {
  const ok = (line: string) => {
    const verdict = runtimeCommandCoverage(line, context);
    if (!verdict.handled && verdict.reason === "syntax") throw new Error(`NBT probe does not parse: ${line}`);
    return verdict.handled;
  };
  // `NoAI` is judged by what the target is known to be (#1179).
  const target = (key: string) => key === "NoAI" ? "@e[type=copper_golem,limit=1]" : "@e[limit=1]";
  const judge = (key: string, value: string) => [
    ok(`data get entity ${target(key)} ${key}`), ok(`data modify entity ${target(key)} ${key} set value ${value}`),
    ok(`data remove entity ${target(key)} ${key}`), ok(`execute if entity @e[nbt={${key}:${value}}]`),
  ].map(mark);
  const rows = Object.entries(nbtKeys).map(([key, [value, note]]) => [code(key), ...judge(key, value), note ?? ""]);
  const display = [...displayKeys].map(key => ({ key, marks: judge(key, "1") }));
  if (new Set(display.map(({ marks }) => marks.join())).size !== 1) throw new Error("Display NBT keys are judged differently; list them one by one");
  rows.push([`表示エンティティのキー（${display.map(({ key }) => code(key)).join("、")}）`, ...display[0]!.marks, "`data`・`execute store` で読み書きできる。`text` のスコアとセレクタは書いた時点の値に固定する（Java と同じ）。回転・せん断・不均一な拡大を含む 16 成分の行列、`keybind`・`nbt`・`object` の文字は書けない"]);
  rows.push(["NBT 全体（パスなし）", mark(ok("data get entity @e[type=item,limit=1]")), "—", "—", "—", "落下アイテムだけ。種類は同じ行の `type=item` で判断し、書いていない行とほかの種類は不可。読めるキーだけを返す（[範囲](#落下アイテムの-nbt-全体)）"]);
  return table(["キー", "読み取り", "書き込み", "削除", "セレクタの `nbt=`", "条件"], rows);
}

const initialModes: Record<typeof initialEntityKeys[keyof typeof initialEntityKeys], [string, string]> = {
  spawn: ["○", "生成時に渡す。後から `data` で変える操作は未対応"],
  armor_stand: ["△", "防具立てだけ反映する。`NoGravity` は[落下アイテムなど](#ランタイムが別の方法で召喚する種類)の召喚にも使える"],
  health: ["△", "BE の体力の範囲に収める。最大体力が Java と違う種類では割合が変わる"],
  no_ai: ["△", `歩くモブの一部（${[...noAiTypes].map(id => code(id.slice("minecraft:".length))).join("・")}）だけ反映する。ほかの種類では省く（警告あり）`],
  name: ["△", "固定の文字だけ。翻訳・スコア・セレクタを含む名前は省く"],
  baby: ["○", "幼体・成体を合わせる。`Age` は幼体を持つ種類、`IsBaby` はゾンビの仲間とピグリン・ゾグリンだけ反映し、ほかの種類では Java と同じく無視する。オタマジャクシと行商人の `Age` は省く（警告あり）"],
  equipment: ["△", "手・頭・胴・脚・足の ID・個数・耐久値だけ。`body`・`saddle` と、耐久値以外のコンポーネントは省く"],
  unsupported: ["×", "省いて召喚・再配置する（警告あり）"],
};
function initialTable(): string {
  const modes = Object.keys(initialModes) as (keyof typeof initialModes)[];
  return table(["NBT のキー", "判定", "扱い"], [["`Tags`、`Rotation`", "○", "そのまま反映する"], ...modes.map(mode => [
    Object.entries(initialEntityKeys).filter(([, value]) => value === mode).map(([key]) => code(key)).join("、"), ...initialModes[mode],
  ]), ["`Passengers`", "△", "[表示エンティティに乗せた mob 1 体](#表示エンティティの乗客)だけ。ほかの組は乗客を省く（警告あり）"], ["上記以外", "×", "省いて召喚・再配置する（警告あり）"]]);
}

// --- items and text ---

const componentValues = ["{}", "1", "1b", '"a"', "[]", '["a"]', '{levels:{"minecraft:sharpness":1}}', '{"minecraft:sharpness":1}', '{title:"a",author:"b",pages:["c"]}', '{blocks:"stone"}'];
/** The limits of supported components. A newly supported component must be described here. */
const blockListNote = "ブロック ID の列挙だけ。タグ・状態・NBT の条件とマクロ行では失敗する。BE で同じ ID になるブロック（色違いのベッドなど）は区別しない";
const comparedNote = "条件で比べる値は残る。条件は有無と完全一致（`=`）だけ";
const lookNote = "アイテムは渡すが、この見た目は再現しない（警告は注意）", effectNote = "アイテムは渡すが、この働きは再現しない（警告は要対応）";
const componentNotes: Record<string, string> = {
  "minecraft:custom_name": "書式つきの固定の文字だけ。255 バイトで切る。16 進の色は 16 色のうち近い色にし、取り消し線・下線は落とす（警告あり）",
  "minecraft:lore": "固定の文字だけ。書式は `custom_name` と同じ。20 行・1 行 50 文字を超えると、BE での表示は未確認（警告あり）",
  "minecraft:item_name": "`custom_name` がなければ BE の名前として付ける。容器・エンティティの NBT 読み出し、`nbt=`、進捗の条件に使う値も残る",
  "minecraft:damage": "BE の耐久値に収まる値だけ。それ以外は実行時に失敗する", "minecraft:unbreakable": "耐久値のないアイテムでは何もしない",
  "minecraft:can_break": blockListNote, "minecraft:can_place_on": blockListNote,
  "minecraft:custom_model_data": `見た目は変わらない。${comparedNote}`, "minecraft:enchantment_glint_override": `光沢は変わらない。${comparedNote}`,
  "minecraft:dyed_color": lookNote, "minecraft:hide_additional_tooltip": lookNote, "minecraft:hide_tooltip": lookNote, "minecraft:trim": lookNote,
  "minecraft:item_model": lookNote, "minecraft:rarity": lookNote, "minecraft:tooltip_display": lookNote, "minecraft:tooltip_style": lookNote,
  "minecraft:attribute_modifiers": effectNote, "minecraft:consumable": effectNote, "minecraft:food": effectNote, "minecraft:max_damage": effectNote,
  "minecraft:max_stack_size": effectNote, "minecraft:use_cooldown": effectNote,
  "minecraft:enchantments": "BE で付かない種類・組み合わせは省き、上限を超えるレベルは下げる（警告あり）",
  "minecraft:stored_enchantments": "エンチャント済みの本だけ。BE の組み合わせとレベルの制限は enchantments と同じ", "minecraft:custom_data": "型を保つ。積み重なるアイテムでは説明の見えない部分に入れ、説明がなければ1行増える（[方式](../runtime-architecture.md#積み重なるアイテムの独自データ981)）",
  "minecraft:written_book_content": "署名済みの本の初版だけ。256 バイトを超えるページは分割し、全体で 50 ページまで。題は 16 バイトまで。ページのクリック操作は落とす（警告あり）",
  "minecraft:count": "個数の完全一致と範囲（`count~{min:1}`）",
};
function componentBlocks(context: RewriteContext, registries: Registries): Record<string, string> {
  const accepts = (line: string) => runtimeCommandCoverage(line, context).handled;
  const components = entriesOf(registries, "data_component_type");
  const gives = (id: string) => componentValues.map(value => `give @s minecraft:${id === "minecraft:written_book_content" ? "written_book" : id === "minecraft:stored_enchantments" ? "enchanted_book" : id === "minecraft:enchantments" ? "iron_sword" : "stone"}[${id}=${value}]`).filter(accepts);
  const given = components.filter(id => gives(id).length);
  const loses = (line: string) => { const result = rewriteCommand(line, context); return "issues" in result && result.issues.some(issue => /^アイテムの(見た目|効果): /.test(issue.message)); };
  const give = (id: string) => given.includes(id) ? gives(id).every(loses) ? "△" : "○" : "×";
  const tested = [...components, "minecraft:count", ...entriesOf(registries, "data_component_predicate_type").filter(id => !components.includes(id))]
    .filter(id => componentValues.some(value => accepts(`clear @s *[${id}=${value}]`) || accepts(`clear @s *[${id}~${value}]`)));
  const note = (id: string) => {
    const text = componentNotes[id];
    if (!text) throw new Error(`Describe the limits of item component ${id} in componentNotes`);
    return text;
  };
  return {
    "item-components": table(["コンポーネント", "`give`・`item replace`", "条件（`clear`・`if items`）", "制限"],
      [...new Set([...given, ...tested])].map(id => [code(short(id)), give(id), mark(tested.includes(id)), note(id)])),
    "item-components-unsupported": list(components.filter(id => !given.includes(id) && !tested.includes(id))),
  };
}

const warns = (result: ReturnType<typeof rewriteCommand>) => "issues" in result && result.issues.some(issue => issue.severity === "warning");
function textBlocks(context: RewriteContext): Record<string, string> {
  const outcome = (command: string) => {
    const verdict = runtimeCommandCoverage(command, context);
    if (!verdict.handled && verdict.reason === "syntax") throw new Error(`Text probe does not parse: ${command}`);
    if (!verdict.handled) return "×";
    return warns(rewriteCommand(command, context)) ? "△" : "○";
  };
  const parts: [string, string, string][] = [
    ["`text`", '{text:"a"}', ""], ["`translate`・`with`", '{translate:"a",with:["b"]}', "翻訳キーが BE で同じ文になるとは限らない。`fallback` は警告なしで落とす"],
    ["`score`", '{score:{name:"@s",objective:"a"}}', ""], ["`selector`", '{selector:"@a"}', "`separator` は落とす"], ["`nbt`（storage・entity・block）", '{storage:"a:b",nbt:"c"}', "行ごと失敗する"],
    ["`keybind`", '{keybind:"key.jump"}', "行ごと失敗する"], ["`object`", '{sprite:"block/stone"}', "行ごと失敗する"],
    ["色の名前・太字などの書式", '{text:"a",color:"red",bold:true}', "見た目の一致は未確認"], ["16 進の色", '{text:"a",color:"#123456"}', "16 色のうち近い色にする"],
    ["`hover_event`", '{text:"a",hover_event:{action:"show_text",value:"b"}}', "文字は出るが、説明は落とす"], ["`font`・`insertion`・`shadow_color`", '{text:"a",font:"a:b",insertion:"c"}', "落とす"],
  ];
  const sign = (text: string) => outcome(`setblock 0 0 0 minecraft:oak_sign{front_text:{messages:[${text},"","",""]}}`);
  const clicks: [string, string][] = [
    ["`run_command`：`trigger`", 'action:"run_command",command:"trigger a"'], ["`run_command`：`function`", 'action:"run_command",command:"function a:b"'],
    ["`run_command`：`setblock`", 'action:"run_command",command:"setblock 0 0 0 stone"'], ["`run_command`：`execute`", 'action:"run_command",command:"execute as @s run function a:b"'],
    ["`run_command`：`tp` などほかの命令", 'action:"run_command",command:"tp @s 0 0 0"'], ["`suggest_command`", 'action:"suggest_command",command:"a"'],
    ["`open_url`", 'action:"open_url",url:"https://example.com"'], ["`copy_to_clipboard`", 'action:"copy_to_clipboard",value:"a"'],
    ["`change_page`", 'action:"change_page",page:1'], ["`show_dialog`", 'action:"show_dialog",dialog:"a:b"'], ["`custom`", 'action:"custom",id:"a:b"'],
  ];
  const signClick = (event: string) => {
    const front = parseSnbt(`{messages:[{text:"a",click_event:{${event}}},"","",""]}`);
    return mark(!!compileSignClicks(new Map([["front_text", front]]), "snbt", context, true).clicks);
  };
  return {
    "text-parts": table(["成分・書式", "`tellraw`・`title`", "`setblock` で置く看板", "差・制限"], parts.map(([label, text, note]) => {
      const tellraw = outcome(`tellraw @a ${text}`), placed = sign(text);
      if (outcome(`title @a actionbar ${text}`) !== tellraw) throw new Error(`tellraw and title differ for ${label}`);
      return [label, tellraw, placed === "○" ? tellraw : placed, note];
    })),
    "click-actions": table(["クリックの操作", "`tellraw`（フォーム）", "看板"], clicks.map(([label, event]) =>
      [label, mark(runtimeCommandCoverage(`tellraw @a {text:"a",click_event:{${event}}}`, context).handled), signClick(event)])),
  };
}

// --- data packs ---

const inferred = (problems: string[]) => mark(!problems.length);
function predicateBlocks(context: RewriteContext, registries: Registries): Record<string, string> {
  const ok = (raw: unknown) => inferred(predicateProblems(readPredicate(raw, context.mappings, "26.3")));
  const entity = (predicate: unknown) => ok({ type: "minecraft:entity_properties", entity: "this", predicate });
  const supported = new Set<string>(runtimeConditions.map(name => `minecraft:${name}`));
  const conditionNotes: Record<typeof runtimeConditions[number], string> = {
    all_of: "入れ子の条件がすべて対応しているとき", any_of: "同上", inverted: "同上", reference: "参照先が対応しているとき。26.3 では ID の文字列で書く",
    random_chance: "確率は定数だけ。Java の乱数列は再現しない", location_check: "対応する項目は下の表",
    entity_scores: "対象は `this` だけ。上下限は整数か、`this`・固定名のスコア", entity_properties: "対象は `this` だけ。対応する項目は下の表",
    int_value_check: "26.2 までは `value_check`。値と上下限は整数か、`this`・固定名のスコア", time_check: "時計はオーバーワールドだけ。`period` なしの値は BE の日数から数える",
  };
  const entityValues: Record<string, [unknown, string?]> = {
    entity_type: ["minecraft:pig", "種類のタグ（`#…`）も使える"], distance: [{ absolute: { max: 1 } }], location: [{ position: { x: 1 } }, "`location_check` と同じ項目だけ"],
    flags: [{ is_on_fire: true }, "`is_on_ground`・`is_on_fire`・`is_sneaking`・`is_sprinting`・`is_swimming`・`is_baby`。`is_flying`・`is_fall_flying`・`is_in_water` は未対応"],
    nbt: ["{OnGround:1b}", "`Tags`、セレクタの `nbt=` で使えるキー、種類を `text_display` に決めたときの `text` だけ。1.20.4 以前の `tag` は独自のキー・`CustomModelData`・`display.Name` だけ"],
    equipment: [{ mainhand: { items: "minecraft:stick" } }, "`body`・`saddle` は未対応。防具立て・ゾンビ・スケルトン・ピグリン・村人・銅ゴーレム以外の Mob の装備は読めないことがある"],
    slots: [{ "container.0": {} }, "`container`・`hotbar`・`inventory`・`weapon`・`armor`（頭から足）・`player.cursor`"],
    "type_specific/player": [{}, "`gamemode`・`level`・`looking_at` だけ"], vehicle: [{}, "乗っているエンティティの条件。対応する項目はこの表と同じ"], passenger: [{}, "どれかの乗客の条件。対応する項目はこの表と同じ"],
    effects: [{ "minecraft:speed": {} }, "強さと残り時間だけ。`ambient`・`visible` と、BE にない効果は未対応"],
  };
  const subTypes = entriesOf(registries, "entity_sub_predicate_type").map(short);
  const accepted = subTypes.filter(name => entity({ [`minecraft:${name}`]: entityValues[name]?.[0] ?? {} }) === "○");
  const described = Object.keys(entityValues);
  if (String([...accepted].sort()) !== String([...described].sort())) throw new Error(`entityValues must describe exactly the supported entity predicate fields: ${accepted.join(", ")}`);
  const locations: [string, unknown, string?][] = [
    ["position", { position: { x: { min: 0 } } }], ["dimension", { dimension: "minecraft:overworld" }], ["block", { block: { blocks: "minecraft:stone" } }, "ID と状態の完全一致だけ。タグ・NBT・状態の範囲は未対応"],
    ["biomes", { biomes: "minecraft:plains" }], ["light", { light: { light: 1 } }], ["fluid", { fluid: { fluids: "minecraft:water" } }, "水と溶岩（流れも区別する）・`minecraft:empty` と、水・溶岩のタグだけ"], ["structures", { structures: "minecraft:village_plains" }],
    ["smokey", { smokey: true }], ["can_see_sky", { can_see_sky: true }],
  ];
  const item = (test: unknown) => entity({ equipment: { mainhand: test } });
  const items: [string, unknown, string?][] = [
    ["`items`", { items: "minecraft:stick" }, "アイテムのタグは未対応"], ["`count`", { count: { min: 1 } }],
    ["`components`：`custom_data`", { components: { "minecraft:custom_data": { a: "b" } } }, "完全一致。JSON の数値は型がわからないため未対応"], ["`components`：`custom_model_data`", { components: { "minecraft:custom_model_data": { floats: [1] } } }],
    ["`components`：`item_name`", { components: { "minecraft:item_name": "a" } }, "書式のない文字だけ"], ["`components`：`enchantment_glint_override`", { components: { "minecraft:enchantment_glint_override": true } }],
    ["`components`：`custom_name`", { components: { "minecraft:custom_name": "a" } }, "静的な文字だけ。BE で同じ見た目の名前は同じとみなす"], ["`components`：`enchantments`", { components: { "minecraft:enchantments": { "minecraft:sharpness": 1 } } }],
    ["`predicates`：`custom_data`", { predicates: { "minecraft:custom_data": { a: "b" } } }, "部分一致"], ["`predicates`：`damage`", { predicates: { "minecraft:damage": { damage: { min: 1 } } } }, "受けた損傷（`damage`）だけ"],
    ["`predicates`：`custom_model_data`", { predicates: { "minecraft:custom_model_data": {} } }, "あるかどうかだけ（Java と同じ）"], ["`predicates`：`enchantments`", { predicates: { "minecraft:enchantments": [{}] } }],
  ];
  return {
    "predicate-conditions": [
      table(["評価する条件", "制限"], runtimeConditions.map(name => [code(name), conditionNotes[name]])),
      `評価しない条件：${list(entriesOf(registries, "loot_condition_type").filter(id => !supported.has(id)))}`,
    ].join("\n\n"),
    "predicate-entity": [
      table(["`entity_properties` の項目", "制限"], accepted.map(name => [code(name), entityValues[name]?.[1] ?? ""])),
      `未対応の項目：${list(subTypes.filter(name => !accepted.includes(name)))}`,
    ].join("\n\n"),
    "predicate-location": table(["`location_check` の項目", "判定", "制限"], locations.map(([name, predicate, note]) => [code(name), ok({ type: "minecraft:location_check", predicate }), note ?? ""])),
    "predicate-item": table(["アイテムの条件", "判定", "制限"], items.map(([name, test, note]) => [name, item(test), note ?? ""])),
  };
}

function triggerBlocks(context: RewriteContext, registries: Registries): Record<string, string> {
  const notes: Record<typeof runtimeTriggers[number], string> = {
    tick: "—", location: "20 tick ごとの検査。何 tick 目に検査するかは Java と比べていない", using_item: "使い始めた次の tick から評価する。弓の使用は実測できていない",
    inventory_changed: "装備だけの変更では達成しない。位置などのプレイヤー条件は、変更の後で処理するときに調べる", consume_item: "バニラで食べられる・飲めるアイテムだけ。`consumable` を付けたアイテムは達成しない",
    player_interacted_with_entity: "実クライアントの右クリックでの確認は未実施（#421）", player_hurt_entity: "ダメージの条件（`damage`）は未対応",
    player_killed_entity: "`killing_blow` は `source_entity`・`direct_entity` だけ。火の玉・ウィザーの頭蓋による撃破は比べていない", entity_hurt_player: "`damage` は攻撃者の条件だけ。ダメージの量・種類のタグは未対応",
    used_totem: "両手に持つと、Java は利き手、BE はオフハンドのトーテムを使う", item_durability_changed: "利き手の道具を自分の操作で使ったときだけ。防具とオフハンドの消耗では達成しない",
    item_used_on_block: "`location` は `match_tool` と、対応する `predicate` の条件だけ。クリエイティブで素手でも反応するブロックに使うと `default_block_use` になる", default_block_use: "`location` は対応する `predicate` の条件だけ。素手の操作は実測できていない",
    any_block_use: "`item_used_on_block` と `default_block_use` のどちらかに当たる操作。Java の記録とは比べていない",
    recipe_crafted: "作業台と持ち物の 2×2 で作る、定形・不定形のレシピだけ（変換できたもの）。かまど・鍛冶台・石切台などと、材料の個数の条件は未対応。達成は作った次の tick",
  };
  for (const name of runtimeTriggers) {
    const definition = readAdvancementDefinition({ criteria: { a: { trigger: `minecraft:${name}`, ...(name === "recipe_crafted" && { conditions: { recipes: "minecraft:stick" } }) } } }, context.mappings, "26.3");
    const trigger = definition?.triggers?.a;
    if (!trigger || "reason" in trigger) throw new Error(`Trigger ${name} is listed but not evaluated`);
  }
  const supported = new Set<string>([...runtimeTriggers, "impossible"].map(name => `minecraft:${name}`));
  return { "advancement-triggers": [
    table(["自動で達成するトリガー", "差・制限"], runtimeTriggers.map(name => [code(name), notes[name]])),
    `自動では達成しないトリガー（\`advancement grant\` による付与は使える）：${list(entriesOf(registries, "trigger_type").filter(id => !supported.has(id)))}`,
  ].join("\n\n") };
}

/** Which data/<namespace>/ directories the converter reads, by converting a pack that has one file in each. */
function packDirectories({ context, reports, java }: DetailInput): string {
  const format = JSON.parse(readFileSync(join(reports, "datapack.json"), "utf8")) as Record<"others" | "registries", Record<string, { elements: boolean; tags: boolean }>>;
  const registries = { ...format.registries, ...Object.fromEntries(Object.entries(format.others).map(([name, value]) => [`minecraft:${name}`, value])) };
  const elements = Object.entries(registries).filter(([, value]) => value.elements).map(([name]) => short(name)).sort();
  const world = mkdtempSync(join(tmpdir(), "je2be-details-"));
  try {
    const write = (path: string, content: string | Uint8Array) => { const file = join(world, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content); };
    write("level.dat", gzipSync(writeNbt({ name: "", tag: nbt.compound({ Data: nbt.compound({ DataVersion: nbt.int(java.dataVersion), DataPacks: nbt.compound({ Enabled: nbt.list("string", [nbt.string("file/probe")]), Disabled: nbt.list("string", []) }) }) }) }, "java")));
    write("datapacks/probe/pack.mcmeta", JSON.stringify({ pack: { description: "", min_format: 1, max_format: 9999 } }));
    const files: Record<string, string> = { function: "say a", advancement: JSON.stringify({ criteria: { a: { trigger: "minecraft:impossible" } } }), recipe: JSON.stringify({ type: "minecraft:crafting_shapeless", ingredients: ["minecraft:dirt", "minecraft:feather"], result: { id: "minecraft:diamond" } }), predicate: JSON.stringify({ type: "minecraft:random_chance", chance: 1 }) };
    for (const name of elements) write(`datapacks/probe/data/probe/${name}/a.${name === "function" ? "mcfunction" : name === "structure" ? "nbt" : "json"}`, files[name] ?? "{}");
    const { report } = collectDatapacks(world, { mappings: context.mappings, blocksJson: join(reports, "blocks.json") });
    // Without npm run setup:grammars the pack's contents are not read, but the omitted directories are the same.
    if (report.diagnostics.some(one => one.reason !== "unavailable")) throw new Error(`The probe pack is not read cleanly: ${JSON.stringify(report.diagnostics)}`);
    // Nested directories are reported by their first segment.
    const omitted = new Set(report.omitted), read = elements.filter(name => !omitted.has(name.split("/")[0]!));
    return `- 変換する：${list(read)}、タグは \`tags/function\`・\`tags/entity_type\`\n- 変換しない（警告 \`DP_OMITTED\`）：${list(elements.filter(name => !read.includes(name)))}、上記以外のタグ`;
  } finally { rmSync(world, { recursive: true, force: true }); }
}

// --- report codes ---

function warningTables(): string {
  const codes = reportCodes();
  return (Object.keys(WARNING_AREAS) as WarningArea[]).flatMap(area => {
    const rows = codes.filter(one => one.area === area);
    return rows.length ? [`### ${WARNING_AREAS[area]}\n\n${table(["コード", "意味", "対処"], rows.map(one => [code(one.code), one.message.replaceAll("<", "&lt;"), one.remedy]))}`] : [];
  }).join("\n\n");
}

export function detailBlocks(input: DetailInput): Record<string, string> {
  const { context, reports, java, bedrock } = input;
  const registries = JSON.parse(readFileSync(join(reports, "registries.json"), "utf8")) as Registries;
  return {
    "versions": `対象の版：Java ${java.version} / BDS ${bedrock}（\`tools/servers.json\`）、ID の対応表は Geyser \`${GEYSER_SOURCE.revision.slice(0, 7)}\`。`,
    ...commandBlocks(context),
    "selectors": selectorTable(context),
    ...gameRuleTables(),
    ...idBlocks(context, registries),
    "entity-types": entityTypeTable(registries),
    "entity-nbt": nbtTable(context),
    "entity-initial": initialTable(),
    ...componentBlocks(context, registries),
    ...textBlocks(context),
    "pack-directories": packDirectories(input),
    ...predicateBlocks(context, registries),
    ...triggerBlocks(context, registries),
    "warning-codes": warningTables(),
  };
}
