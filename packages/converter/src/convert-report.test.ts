import { readdirSync, readFileSync } from "node:fs";
import { attributeSupport, bossbarDisplayLoss, CommandParser, compileMacroTemplate, damageCauseLoss, displayWarnings, equipmentReasons, initialEntityKeys, initialStateWarning, mannequinReasons, nbt, prepareEntityInitialState, rewriteSelectorString, runtimeCommandRejection, serializeCommandIR, toCommandIR, type CommandTreeNode, type InitialStateIssue, type NbtTag, spectateViewLoss, summonShapeErrors } from "@je2be/core";
import { describe, expect, it } from "vitest";
import { classifyReason, collectWarnings, describeScope, HAZARD_RULES, isJapanese, MARKDOWN_ROWS_PER_CODE, remedyKind, reportCodes, renderMarkdownReport, UNDECIDED, type ReportWarning, type WarningArea } from "./convert-report.ts";
import type { ConvertReport } from "./convert.ts";
import { lineRejectionReasons, macroRejectionReasons } from "./datapacks.ts";
import { chainStopNote, deferredMacro, deferredSuccess, delegatedResult, sharedStateReason } from "./command-chains.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
/** 文字列リテラルの中身。テンプレートの ${…} は代表の値に置き換える。 */
const literals = (text: string, pattern: RegExp): string[] =>
  [...text.matchAll(pattern)].map(m => m[1]!.replace(/\$\{[^}]*\}/g, "x"));

/** 理由を出す箇所を読み、規則のない理由が足されたら落とす。 */
const sources: [WarningArea, string[]][] = [
  ["datapack", literals(source("./datapacks.ts"), /reason: "([^"]+)"/g)],
  ["datapack", Object.values(lineRejectionReasons)],
  ["datapack", Object.values(macroRejectionReasons)],
  ["datapack", literals(source("../../core/src/command/macro-template.ts"), /issue\(["`]([^"`]+)["`]/g)],
  ["datapack", ["unavailable", "ambiguous", "1.20.4 → 1.20.5: 旧アイテム tag を変換できない"]],
  ["entity", literals(source("./placed-entities.ts"), /skip\("([^"]+)"\)/g)],
  ["entity", literals(source("./placed-entities.ts"), /omit\([^,]+, [`"]([^`"]+)[`"]\)/g)],
  ["entity", ["テキストのセレクタ: x", "score の対象のセレクタ: x", "表示エンティティの NBT を読み取れない: x"]],
  ["entity", literals(source("./placed-entities.ts"), /"((?:表示エンティティ|1\.20\.5 より前)[^"]*)"/g)],
  ["chain", literals(source("./command-chains.ts"), /(?:return |reason: |skip\()[`"]([^`"]+)[`"]/g)],
  ["chain", literals(source("./command-rewrite.ts"), /reason: "([^"]+)"/g)],
  ["chain", ["ランタイムパックを初期化できない: Error: x", "ランタイムパックを生成しない呼び出し", "DataVersion 1 の文法がない。変換の対象外の版です",
    "unsupported entity NBT: writing entity NBT (data merge entity) is not supported", "unsupported runtime command: scoreboard: unsupported score form", "unsupported block NBT: block key Lock cannot be written"]],
  ["chain", ["unsupported dimension: demo:room"]],
  ["command_block", ["カスタムディメンション demo:room は BE にない"]],
  ["command_block", literals(source("../../core/src/features/entity/rewrite.ts"), /unsupported\("([^"]+)"\)/g)],
  ["command_block", ["text_display", "item_display", "block_display"].flatMap(type => displayWarnings(`minecraft:${type}`))],
  ["command_block", ["DataVersion 不明 の文法がない。変換の対象外の版です", "BE にチームはない（team=）", "26.2 → 26.3: x"]],
  ["score", literals(source("./convert.ts"), /reason: "([^"]+)"/g)],
  ["storage", ["Error: storage value is not a compound"]],
  ["sign", [...literals(source("../../core/src/features/text/sign-click.ts"), /issues\.push\(`([^`]+)`/g), ...literals(source("../../core/src/features/text/sign-click.ts"), /issues\.push\("([^"]+)"/g),
    ...literals(source("./sign-clicks.ts"), /issues(?:\.push\(|: \[)"([^"]+)"/g), "看板の front_text の 1 行目: クリック命令の構文・権限を再現できない: /op x"]],
];

describe("警告コード", () => {
  it.each(sources.flatMap(([area, reasons]) => reasons.map(reason => [area, reason] as const)))("%s: %s に警告コードがある", (area, reason) => {
    expect(classifyReason(area, reason)).toMatchObject({ code: expect.stringMatching(/^[A-Z_]+$/), message: expect.stringMatching(/[ぁ-んァ-ヶ一-龠]/) });
  });

  it("理由を出す箇所を読み取れている", () => {
    for (const [area, reasons] of sources) expect(reasons.length, area).toBeGreaterThan(0);
    expect(sources.find(([area]) => area === "entity")![1]).toContain("乗客の再配置は未対応");
    expect(sources.flat(2).filter(reason => reason.startsWith("表示エンティティ"))).toHaveLength(6);
  });

  it("ランタイムが実行できない関数の行は、行ごとの警告として Markdown と JSON に出る (#624)", () => {
    const diagnostics = [
      { pack: "p", path: "data/p/function/a.mcfunction:2", reason: lineRejectionReasons.executeStep, command: "execute positioned over world_surface run say", error: "unsupported execute step: execute positioned over" },
      { pack: "p", path: "data/p/function/a.mcfunction:3", reason: lineRejectionReasons.entityCondition, command: "execute if data entity @s Brain run say", error: "unsupported entity NBT: x" },
      { pack: "p", path: "data/p/function/a.mcfunction:4", reason: lineRejectionReasons.runtimeCommand, command: "scoreboard players reset * obj", error: "unsupported runtime command: scoreboard: unsupported score form" },
    ];
    const warnings = collectWarnings({ ...empty, datapacks: { functions: 1, omitted: [], nativeLines: { delegated: 0, undelegated: 0 }, diagnostics } });
    expect(warnings.map(w => w.code)).toEqual(["DP_EXECUTE_STEP", "DP_ENTITY_NBT", "DP_RUNTIME_COMMAND"]);
    expect(warnings.every(w => w.area === "datapack" && w.severity === "action")).toBe(true);
    const md = renderMarkdownReport(empty, warnings, ctx);
    expect(md).toContain("DP_EXECUTE_STEP");
    expect(md).toContain("この行は実行時に失敗する");
    expect(JSON.parse(JSON.stringify(warnings))).toMatchObject([{ code: "DP_EXECUTE_STEP", where: "p data/p/function/a.mcfunction:2" }, { code: "DP_ENTITY_NBT" }, { code: "DP_RUNTIME_COMMAND", detail: "unsupported runtime command: scoreboard: unsupported score form" }]);
  });

  // 配布マップの DP_RUNTIME_COMMAND に現れた系統（#838）。error は core が実際に返す文から取る。
  const runtimeParser = new CommandParser({ type: "root", children: {
    scoreboard: { type: "literal", children: {
      objectives: { type: "literal", children: {
        add: { type: "literal", children: { objective: { type: "argument", parser: "minecraft:objective", children: { criteria: { type: "argument", parser: "minecraft:objective_criteria", executable: true, children: { displayName: { type: "argument", parser: "minecraft:component", executable: true } } } } } } },
        modify: { type: "literal", children: { objective: { type: "argument", parser: "minecraft:objective", children: { numberformat: { type: "literal", children: { blank: { type: "literal", executable: true } } } } } } },
      } },
      players: { type: "literal", children: {
        reset: { type: "literal", children: { targets: { type: "argument", parser: "minecraft:score_holder", properties: { amount: "multiple" }, executable: true, children: { objective: { type: "argument", parser: "minecraft:objective", executable: true } } } } },
        operation: { type: "literal", children: { targets: { type: "argument", parser: "minecraft:score_holder", properties: { amount: "multiple" }, children: { targetObjective: { type: "argument", parser: "minecraft:objective", children: { operation: { type: "argument", parser: "minecraft:operation", children: { source: { type: "argument", parser: "minecraft:score_holder", properties: { amount: "multiple" }, children: { sourceObjective: { type: "argument", parser: "minecraft:objective", executable: true } } } } } } } } } } },
      } },
    } },
    tellraw: { type: "literal", children: { targets: { type: "argument", parser: "minecraft:entity", properties: { amount: "multiple", type: "players" }, children: { message: { type: "argument", parser: "minecraft:component", executable: true } } } } },
    summon: { type: "literal", children: { entity: { type: "argument", parser: "minecraft:resource", properties: { registry: "minecraft:entity_type" }, children: { pos: { type: "argument", parser: "minecraft:vec3", children: { nbt: { type: "argument", parser: "minecraft:nbt_compound_tag", executable: true } } } } } } },
  } } as CommandTreeNode, { textFormat: "snbt" });
  const rejection = (line: string) => {
    const parsed = runtimeParser.parse(line);
    if (!parsed.ok) throw new Error(`${line}: ${parsed.error.message}`);
    return runtimeCommandRejection(toCommandIR(line, parsed.nodes))!;
  };
  it.each([
    ["scoreboard objectives modify obj numberformat blank", "SCORE_DISPLAY", "numberformat"],
    ["scoreboard objectives add obj minecraft.custom:minecraft.crouch_one_cm", "SCORE_CRITERION", "判定基準"],
    ["scoreboard objectives add obj dummy {text:\"x\",color:\"gold\"}", "SCORE_OBJECTIVE_NAME", "表示名"],
    ["tellraw @a {nbt:\"Brain\",entity:\"@s\"}", "TEXT_NBT", "nbt 成分"],
    ["tellraw @a {nbt:\"CustomName\",block:\"~ ~ ~\"}", "TEXT_NBT", "nbt 成分"],
    ["summon minecraft:text_display ~ ~ ~ {text:{nbt:\"a\",storage:\"demo:a\"}}", "DISPLAY_TEXT", "動的なテキスト"],
    ["summon minecraft:item_display ~ ~ ~ {transformation:[1f,0f,0f,0f,0f,2f,0f,0f,0f,0f,1f,0f,0f,0f,0f,1f]}", "DISPLAY_MATRIX", "行列"],
  ])("ランタイム専用コマンドの未対応を原因ごとに分ける: %s (#838)", (command, suffix, text) => {
    expectRuntimeCause(command, rejection(command), suffix, text);
  });
  it.each([
    ["summon text_display ~ ~ ~ {}", "unsupported runtime command: summon: Error: text: unsupported entity NBT: CustomName requires a static text component for nameTag", "DISPLAY_TEXT", "動的なテキスト"],
    ["random value 1..6 demo:a", "unsupported runtime command: random: named sequence", "RANDOM_SEQUENCE", "乱数列の名前"],
    ["random reset * 5", "unsupported runtime command: random: sequence seed", "RANDOM_SEQUENCE", "シード"],
    ["damage @s 1 my:type", "unsupported runtime command: damage: unsupported damage type: my:type", "DAMAGE_TYPE", "独自のダメージ種別"],
    ["data modify storage demo:a k set from block ~ ~ ~ Items", "unsupported runtime command: data: unsupported storage form", "STORAGE", "from block"],
  ])("ランタイム専用コマンドの未対応を error の文から分ける: %s (#838)", expectRuntimeCause);

  function expectRuntimeCause(command: string, error: string, suffix: string, text: string) {
    expect(error).toMatch(/^unsupported runtime command: /);
    const diagnostics = [{ pack: "p", path: "data/p/function/a.mcfunction:1", reason: lineRejectionReasons.runtimeCommand, command, error }];
    const head = { dimension: "minecraft:overworld", pos: [0, 64, 0] as [number, number, number] }, next = { ...head, pos: [0, 64, 1] as [number, number, number] };
    const blocks = [head.pos, next.pos];
    const warnings = collectWarnings({ ...empty, datapacks: { ...empty.datapacks, diagnostics }, commands: { ...report.commands!, commandBlocks: [], hazards: [], signs: [], chains: [
      { head, blocks, status: "unsupported", reason: error },
      { head, blocks, status: "runtime", reason: "x", launcherId: "c0", skipped: [{ at: next, reason: error }] },
    ] } });
    const actions = warnings.filter(w => w.severity === "action");
    expect(actions.map(w => w.code).sort()).toEqual(["CHAIN_BLOCK_SKIPPED", `CHAIN_RUNTIME_COMMAND_${suffix}`, `DP_RUNTIME_COMMAND_${suffix}`]);
    for (const warning of actions) expect(warning).toMatchObject({ message: expect.stringContaining(text), detail: error });
    const md = renderMarkdownReport(empty, warnings, ctx);
    expect(md).toContain(text);
    expect(md).not.toMatch(/unsupported|Error:|BE keeps/);
  }

  it("storage への from block は、ブロック NBT の未対応として分ける (#838)", () => {
    const error = "unsupported block NBT: block key Lock is not exposed";
    const command = "data modify storage demo:a k set from block ~ ~ ~ Lock";
    const warnings = collectWarnings({ ...empty, datapacks: { ...empty.datapacks, diagnostics: [{ pack: "p", path: "a:1", reason: lineRejectionReasons.blockNbt, command, error }] } });
    expect(warnings).toMatchObject([{ code: "DP_BLOCK_NBT", message: expect.stringContaining("ブロック NBT の読み書き") }]);
    expect(classifyReason("chain", error)).toMatchObject({ code: "CHAIN_BLOCK_NBT", message: expect.stringContaining("from block") });
  });

  it("entity への from block は、エンティティ NBT の未対応として出す (#967)", () => {
    const command = "data modify entity @s CustomName set from block 0 0 0 CustomName";
    const error = "unsupported entity NBT: block source: block key CustomName is not exposed";
    const warnings = collectWarnings({ ...empty, datapacks: { ...empty.datapacks, diagnostics: [{ pack: "p", path: "a:1", reason: lineRejectionReasons.entityNbt, command, error }] } });
    expect(warnings).toMatchObject([{ code: "DP_ENTITY_NBT", detail: error }]);
    expect(classifyReason("chain", error)).toMatchObject({ code: "CHAIN_ENTITY_NBT" });
  });

  it.each([undefined, "unsupported runtime command: schedule: unsupported schedule form", "unsupported runtime command: scoreboard: unsupported score form", "unsupported runtime command: brandnew: x", "別の理由"])("知らないランタイム専用コマンドの未対応は汎用文で受ける: %s (#838)", error => {
    const diagnostics = [{ pack: "p", path: "a:1", reason: lineRejectionReasons.runtimeCommand, ...(error === undefined ? {} : { error }) }];
    expect(collectWarnings({ ...empty, datapacks: { ...empty.datapacks, diagnostics } }).map(w => w.code)).toEqual(["DP_RUNTIME_COMMAND"]);
    if (error?.startsWith("unsupported")) expect(classifyReason("chain", error)?.code).toBe("CHAIN_RUNTIME_COMMAND");
  });

  it("未対応のセレクタ引数とブロックタグは、execute のサブコマンドの未対応と分けて出す (#783)", () => {
    const diagnostics = [
      { pack: "p", path: "data/p/function/a.mcfunction:1", reason: lineRejectionReasons.selectorArgument, command: "execute as @e[predicate=#p:a] run say", error: "unsupported selector argument: predicate=#p:a (execute as)" },
      { pack: "p", path: "data/p/function/a.mcfunction:2", reason: "block tag condition unsupported", command: "execute unless block ~ ~ ~ #logs run say", error: "unsupported block tag: #minecraft:logs (execute unless block)" },
      { pack: "p", path: "data/p/function/a.mcfunction:3", reason: "block tag condition ambiguous", command: "execute if block ~ ~ ~ #p:pots run say", error: "ambiguous block tag: #p:pots (x)" },
    ];
    const warnings = collectWarnings({ ...empty, datapacks: { functions: 1, omitted: [], nativeLines: { delegated: 0, undelegated: 0 }, diagnostics } });
    expect(warnings).toMatchObject([
      { code: "DP_SELECTOR_ARGUMENT", severity: "action", detail: "unsupported selector argument: predicate=#p:a (execute as)", remedy: expect.stringContaining("引数名") },
      { code: "DP_BLOCK_TAG", severity: "action", detail: "unsupported block tag: #minecraft:logs (execute unless block)", remedy: expect.stringContaining("個々のブロック") },
      { code: "DP_BLOCK_TAG_AMBIGUOUS", severity: "action", detail: "ambiguous block tag: #p:pots (x)" },
    ]);
    const md = renderMarkdownReport(empty, warnings, ctx);
    for (const text of ["DP_SELECTOR_ARGUMENT", "DP_BLOCK_TAG"]) expect(md).toContain(text);
    expect(md).not.toContain("DP_EXECUTE_STEP");
  });

  it("保存済みチームは名前と未移植であることを Markdown と JSON に出し、なければ警告しない (#642)", () => {
    const scores = { ...empty.scores, teams: [{ name: "Enemy", members: 2, options: { friendlyFire: "false", color: "dark_red" } }] };
    const warnings = collectWarnings({ ...empty, scores });
    expect(JSON.parse(JSON.stringify(warnings))).toEqual([expect.objectContaining({ code: "SCORE_TEAM_UNSUPPORTED", severity: "action", area: "score", where: "チーム Enemy", what: "メンバー 2、friendlyFire=false、color=dark_red" })]);
    expect(renderMarkdownReport({ ...empty, scores }, warnings, ctx)).toMatch(/\| チーム Enemy \| `メンバー 2、friendlyFire=false、color=dark_red` \| [^|]*BE ワールドに移していない[^|]* \|[^|]*\| SCORE_TEAM_UNSUPPORTED \|/);
    expect(collectWarnings(empty)).toEqual([]);
    expect(collectWarnings({ ...empty, scores: { ...empty.scores, teams: [] } })).toEqual([]);
  });

  it("保存済み目的変数の未対応の判定基準と描画の種類を Markdown と JSON に出し、なければ警告しない (#855)", () => {
    const scores: ConvertReport["scores"] = { ...empty.scores, unsupported: [{ objective: "hp", kind: "criterion", value: "health" }, { objective: "hp", kind: "render_type", value: "hearts" }] };
    const warnings = collectWarnings({ ...empty, scores });
    expect(JSON.parse(JSON.stringify(warnings))).toEqual([
      expect.objectContaining({ code: "SCORE_CRITERION_UNSUPPORTED", severity: "action", area: "score", where: "スコア hp", what: "判定基準 health" }),
      expect.objectContaining({ code: "SCORE_RENDER_TYPE_UNSUPPORTED", severity: "caution", area: "score", where: "スコア hp", what: "描画の種類 hearts" }),
    ]);
    const md = renderMarkdownReport({ ...empty, scores }, warnings, ctx);
    expect(md).toMatch(/\| スコア hp \| `判定基準 health` \| [^|]*dummy と同じ扱い[^|]* \|[^|]*\| SCORE_CRITERION_UNSUPPORTED \|/);
    expect(md).toMatch(/\| スコア hp \| `描画の種類 hearts` \| [^|]*ハート表示[^|]* \|[^|]*\| SCORE_RENDER_TYPE_UNSUPPORTED \|/);
    expect(collectWarnings({ ...empty, scores: { ...empty.scores, unsupported: [] } })).toEqual([]);
  });

  it("分類できない英語の理由は UNCLASSIFIED にして詳細を出さない", () => {
    const warnings = collectWarnings({ ...empty, datapacks: { functions: 0, omitted: [], nativeLines: { delegated: 0, undelegated: 0 }, diagnostics: [{ pack: "p", path: "x", reason: "brand new internal reason" }] } });
    expect(warnings).toMatchObject([{ code: "UNCLASSIFIED" }]);
    expect(renderMarkdownReport(empty, warnings, ctx)).not.toContain("brand new internal reason");
  });
});

const empty: ConvertReport = {
  scores: { objectives: 0, participants: 0, skipped: [] },
  storage: { entries: 0, errors: [] },
  entities: { scheduled: 0, skipped: [], fields: [] },
  datapacks: { functions: 0, omitted: [], nativeLines: { delegated: 0, undelegated: 0 }, diagnostics: [] },
};
const ctx = { dataVersion: 4790, converterVersion: "git test", chunkerVersion: "1.21.0", mappingJavaVersion: "26.3", mappingDataVersion: 4790 };

const report: ConvertReport = {
  scores: { objectives: 1, participants: 2, skipped: [{ objective: "kills", participant: "0b6d4e7a-1f2c-4d3e-9a8b-7c6d5e4f3a2b", reason: "UUID に対応する再配置対象がない" }] },
  storage: { entries: 1, errors: [{ source: "demo:data", reason: "Error: storage value is not a compound" }] },
  entities: {
    scheduled: 1,
    skipped: [{ type: "minecraft:marker", dimension: "minecraft:overworld", pos: { x: 1.5, y: 64, z: -2.25 }, field: "type", reason: "Java 専用。代替エンティティの移植対象" },
      { type: "minecraft:falling_block", dimension: "minecraft:overworld", pos: { x: 3, y: 64, z: 0 }, field: "type", reason: "BE で召喚できない種類 minecraft:falling_block" },
      { type: "minecraft:illusioner", dimension: "minecraft:overworld", pos: { x: 4, y: 64, z: 0 }, field: "type", reason: "BE に対応する種類がない minecraft:illusioner" }],
    fields: [{ type: "minecraft:armor_stand", dimension: "minecraft:overworld", uuid: "u", pos: { x: 0, y: 64, z: 0 }, field: "NoGravity", reason: "保存値の復元は未対応" }],
  },
  datapacks: { functions: 3, omitted: ["advancement", "functions"], nativeLines: { delegated: 0, undelegated: 0 }, diagnostics: [
    { pack: "file/demo", path: "data/demo/function/a.mcfunction:2", reason: "command parse failed", command: "sya hi", error: "不明なコマンドかサブコマンド 'sya'（1文字目）" },
    { pack: "file/demo", path: "data/demo/function/m.mcfunction:1", reason: "macro hole can change command shape", start: 1, end: 9, command: "$$(cmd) hi" },
    { pack: "file/demo", path: "data/demo/tags/function/load.json", reason: "invalid tag JSON" },
  ] },
  commands: {
    textFormat: "json",
    counts: { rewritten: 0, unchanged: 1, unsupported: 2, invalid: 1 },
    commandBlocks: [
      { dimension: "minecraft:overworld", pos: [10, 64, 3], java: "say | hi", status: "unsupported", issues: [{ severity: "unsupported", message: "BE にチームはない（team=）" }] },
      { dimension: "minecraft:overworld", pos: [11, 64, 3], java: "foo", status: "invalid", issues: [], error: "不明なコマンドかサブコマンド 'foo'（0文字目）" },
      { dimension: "minecraft:the_nether", pos: [0, 70, 0], java: "data get storage a:b", status: "unsupported", bedrock: "je2be:run \"c0\"", issues: [{ severity: "unsupported", message: "storage は BE にない" }] },
    ],
    chains: [
      { head: { dimension: "minecraft:overworld", pos: [10, 64, 3] }, blocks: [[10, 64, 3]], status: "unsupported", reason: "unsupported entity NBT: writing entity NBT (data merge entity) is not supported", at: { dimension: "minecraft:overworld", pos: [10, 64, 3] } },
      { head: { dimension: "minecraft:the_nether", pos: [0, 70, 0] }, blocks: [[0, 70, 0]], status: "runtime", launcherId: "c0", reason: "BE コマンド 1 個に変換できない命令があり、チェーン全体をランタイムで実行する" },
      { head: { dimension: "minecraft:overworld", pos: [12, 64, 3] }, blocks: [[12, 64, 3]], status: "native", reason: "全コマンドを BE コマンドとして保持できる" },
      { head: { dimension: "minecraft:overworld", pos: [20, 64, 3] }, blocks: [[20, 64, 3]], status: "runtime", launcherId: "c1", deferred: true, reason: "委譲したエンティティの変化を後ろの命令が読むため、チェーン全体をその tick のコマンドブロックの後に実行する" },
      { head: { dimension: "minecraft:overworld", pos: [30, 64, 3] }, blocks: [[30, 64, 3]], status: "runtime", launcherId: "c2", deferred: true, reason: deferredSuccess },
      { head: { dimension: "minecraft:overworld", pos: [32, 64, 3] }, blocks: [[32, 64, 3]], status: "runtime", launcherId: "c3", deferred: true, reason: sharedStateReason({ dimension: "minecraft:overworld", pos: [30, 64, 3] }, "score s") },
      { head: { dimension: "minecraft:overworld", pos: [34, 64, 3] }, blocks: [[34, 64, 3]], status: "unsupported", reason: delegatedResult },
      { head: { dimension: "minecraft:overworld", pos: [40, 64, 3] }, blocks: [[40, 64, 3], [40, 64, 4]], status: "runtime", launcherId: "c4",
        reason: "BE コマンド 1 個に変換できない命令があり、チェーン全体をランタイムで実行する",
        skipped: [{ at: { dimension: "minecraft:overworld", pos: [40, 64, 4] }, reason: "ランタイム実行・BE への委譲ともに未対応: particle" }] },
      { head: { dimension: "minecraft:overworld", pos: [42, 64, 3] }, blocks: [[42, 64, 3]], status: "runtime", launcherId: "c5", deferred: true, reason: deferredMacro },
    ],
    hazards: [
      { kind: "runtime_success_read", at: { dimension: "minecraft:overworld", pos: [21, 64, 3] }, related: [{ dimension: "minecraft:overworld", pos: [20, 64, 3], command: "say a" }], reason: "比較器が、tick の最後にランタイムで実行するチェーンの先頭を読む。BE では先頭が失敗を返すため、比較器は点灯しない" },
      { kind: "runtime_native_state", state: "score s", at: { dimension: "minecraft:the_nether", pos: [0, 70, 0], function: "demo:tick", command: "scoreboard players set #t s 1" },
        related: [1, 2, 3, 4].map(z => ({ dimension: "minecraft:overworld", pos: [12, 64, z] as [number, number, number] })), reason: "x" },
      { kind: "repeat_chunk_state", state: "tag t", at: { dimension: "minecraft:overworld", pos: [0, 64, 0] }, related: [{ dimension: "minecraft:overworld", pos: [16, 64, 0] }], reason: "x" },
      { kind: "command_block_write", at: { function: "demo:edit", command: "data merge block 1 2 3 {Command:\"say\"}" }, reason: "ブロックの NBT のうち、コマンドブロックの動作を決める項目（Command など）を書き換える" },
    ],
  },
};

describe("Markdown のレポート", () => {
  const warnings = collectWarnings(report);
  const md = renderMarkdownReport(report, warnings, ctx);

  it("全項目に警告コードが付き、分類できないものがない", () => {
    expect(warnings.map(w => w.code)).not.toContain("UNCLASSIFIED");
    expect(warnings.map(w => w.code).sort()).toEqual([
      "CHAIN_BLOCK_SKIPPED", "CHAIN_DELEGATED_RESULT", "CHAIN_ENTITY_NBT", "CHAIN_REPEAT_CHUNK_ORDER", "CHAIN_RUNTIME", "CHAIN_RUNTIME", "CHAIN_RUNTIME_DEFERRED", "CHAIN_RUNTIME_DEFERRED_MACRO", "CHAIN_RUNTIME_DEFERRED_SHARED", "CHAIN_RUNTIME_DEFERRED_SUCCESS", "CHAIN_SHARED_STATE", "CHAIN_SUCCESS_READ", "CMD_INVALID", "CMD_NOT_NATIVE", "CMD_NOT_NATIVE", "CMD_WRITES_COMMAND_BLOCK", "DP_FUNCTION_DIRECTORY", "DP_MACRO_SHAPE", "DP_OMITTED", "DP_PARSE_FAILED", "DP_TAG_JSON",
      "ENTITY_FIELD_NOT_RESTORED", "ENTITY_JAVA_ONLY", "ENTITY_NO_BEDROCK_TYPE", "ENTITY_UNSUMMONABLE", "SCORE_ENTITY_MISSING", "STORAGE_UNREADABLE",
    ]);
    // ランタイムで動くチェーンのブロックの書き換えの結果は要対応にしない。
    expect(warnings.find(w => w.where === "minecraft:the_nether (0, 70, 0)")).toMatchObject({ severity: "info" });
  });

  it("場所・元のコマンド・日本語の理由を示す", () => {
    expect(md).toContain("| minecraft:overworld (10, 64, 3) | `say \\| hi` | BE のコマンド 1 個に書き換えられない（詳細: BE にチームはない（team=）） |");
    expect(md).toContain("file/demo data/demo/function/a.mcfunction:2");
    expect(md).toContain("`sya hi`");
    expect(md).toContain("| minecraft:overworld (10, 64, 3) | `say \\| hi` | エンティティの NBT の読み書きのうち");
    expect(describeScope(report, ctx).notChecked).toContain("データパックの関数・関数タグ以外の内容（advancement）");
    expect(md).toContain("不明なコマンドかサブコマンド 'sya'");
    expect(md).toContain("file/demo data/demo/function/m.mcfunction:1（2〜9 文字目）");
    expect(md).toContain("| minecraft:overworld (1.50, 64, -2.25) | `minecraft:marker` | Java 専用のエンティティで、BE に同じものがない");
  });

  it("5.5 の静的な警告を Java の場所と関数のパスで示す（#371）", () => {
    expect(warnings.find(w => w.code === "CHAIN_SUCCESS_READ")).toMatchObject({ severity: "action", where: "minecraft:overworld (21, 64, 3)／関係: minecraft:overworld (20, 64, 3)" });
    expect(warnings.find(w => w.code === "CHAIN_SHARED_STATE")).toMatchObject({
      severity: "caution", what: "scoreboard players set #t s 1",
      where: "minecraft:the_nether (0, 70, 0) の 関数 demo:tick（score s）／関係: minecraft:overworld (12, 64, 1)、minecraft:overworld (12, 64, 2)、minecraft:overworld (12, 64, 3) ほか 1 箇所",
      remedy: expect.stringMatching(/^Java 側で/),
    });
    expect(warnings.find(w => w.code === "CMD_WRITES_COMMAND_BLOCK")).toMatchObject({ area: "command_block", where: "関数 demo:edit" });
    expect(md).toContain("CHAIN_REPEAT_CHUNK_ORDER");
  });

  it("ランタイムのチェーンで実行できないブロックを要対応として示す（#747）", () => {
    expect(warnings.find(w => w.code === "CHAIN_BLOCK_SKIPPED")).toMatchObject({
      severity: "action", where: "minecraft:overworld (40, 64, 3) から 2 個のチェーン（該当: minecraft:overworld (40, 64, 4)）",
      detail: "ランタイム実行・BE への委譲ともに未対応: particle",
    });
    expect(warnings.find(w => w.code === "CHAIN_RUNTIME_DEFERRED_MACRO")).toMatchObject({ severity: "info" });
  });

  it("チェーンで失敗させた解析不能・看板・書見台のブロックを UNCLASSIFIED にしない（#760）", () => {
    const at = (z: number) => ({ dimension: "minecraft:overworld", pos: [50, 64, z] as [number, number, number] });
    const reasons = [
      "Java コマンドを解析できない: 不明なコマンドかサブコマンド 'playsound'",
      "看板の配置を変換できない: BE に対応するブロック状態がない（unknown）",
      "書見台の本の設置には has_book=true と非通電の状態が必要",
      "本入り書見台の変換は Java 26.3 のコマンドに対応",
    ];
    const chain = { head: at(0), blocks: reasons.map((_, z) => at(z + 1).pos), status: "runtime" as const, launcherId: "c9", reason: "x",
      skipped: reasons.map((reason, z) => ({ at: at(z + 1), reason })) };
    const input = { ...report, commands: { ...report.commands!, chains: [chain] } };
    const skipped = collectWarnings(input).filter(w => w.area === "chain" && w.where.includes("該当"));
    expect(skipped.map(w => [w.code, w.detail])).toEqual(reasons.map(reason => ["CHAIN_BLOCK_SKIPPED", reason]));
    expect(collectWarnings(input).filter(w => w.code === "UNCLASSIFIED")).toEqual([]);
  });

  it("未対応のチェーンを止める行の件数と、多い順の理由を見込みとして示す（#1385）", () => {
    expect(md).not.toContain("## 未対応のチェーンを止める行");
    const at = { dimension: "minecraft:overworld", pos: [50, 64, 0] as [number, number, number] };
    const stop = (line: number, reason: string) => ({ at, function: "demo:a", line, reason });
    const missing = "呼び出し先の関数が見つからない: demo:gone";
    const lines = [{ at, reason: delegatedResult }, stop(3, missing), stop(5, "呼び出し先の関数が見つからない: demo:lost"), stop(7, "unsupported entity NBT: x"), stop(8, "ランタイム実行・BE への委譲ともに未対応: particle")];
    const chain = (total: number, listed: typeof lines) => ({ head: at, blocks: [at.pos], status: "unsupported" as const, reason: delegatedResult, at, stops: { note: chainStopNote, total, lines: listed } });
    const render = (...chains: ReturnType<typeof chain>[]) => {
      const input = { ...report, commands: { ...report.commands!, chains } };
      return renderMarkdownReport(input, collectWarnings(input), ctx);
    };
    const row = render(chain(5, lines)).split("\n").find(line => line.startsWith("| minecraft:overworld (50, 64, 0) | 5 行 |"))!;
    expect(row.indexOf("demo:gone）：2 行（関数 demo:a の 3 行目 など）")).toBeGreaterThan(0);
    expect(row.indexOf("：1 行（minecraft:overworld (50, 64, 0)）")).toBeGreaterThan(row.indexOf("demo:gone"));
    expect(row).toContain("<br>ほか 1 種類の理由 |");
    expect(row).not.toContain("unsupported entity NBT");
    expect(render(chain(5, lines))).toContain(chainStopNote);
    expect(render(chain(150, lines))).toContain("| 150 行（理由の内訳は 5 行分） |");
    expect(render(chain(1, lines.slice(0, 1)))).not.toContain("## 未対応のチェーンを止める行");
    expect(render(...Array.from({ length: 22 }, () => chain(5, lines)))).toContain("| ほか 2 本（全件は JSON レポートを参照） | — | — |");
  });

  it("英語の内部の理由をそのまま出さない", () => {
    for (const english of ["command parse failed", "macro hole", "invalid tag JSON", "unsupported entity NBT", "writing entity NBT", "storage value is not a compound"]) {
      expect(md).not.toContain(english);
    }
    for (const w of warnings) expect(isJapanese(w.message)).toBe(true);
  });

  it("概要に版・範囲・件数を書き、警告がないことを保証と書かない", () => {
    expect(md).toContain("入力の版: DataVersion 4790");
    expect(md).toContain("変換器の版: git test（地形変換器 Chunker 1.21.0、ID の対応表 Java 26.3）");
    expect(md).toMatch(/要対応: 13 件、注意: 7 件、情報: 7 件/);
    expect(md).toContain("### 検査していない範囲");
    expect(md).toContain("ランタイムで実行するチェーンの BE 上の動作");
    expect(md).toContain("保証するものではありません");
    expect(md).not.toMatch(/動作を保証します|保証する。/);
  });

  it("行った処理から範囲を作る", () => {
    const scope = describeScope(empty, { ...ctx, dataVersion: 3700 });
    expect(scope.processed).toContain("有効なデータパックの関数はなかった");
    expect(scope.notChecked).toContain("コマンドブロックのコマンド（書き換えを行っていない）");
    expect(scope.notChecked.some(n => n.includes("Java 26.3 と異なる版"))).toBe(true);
    expect(describeScope(report, ctx).notChecked.some(n => n.includes("異なる版"))).toBe(false);
    expect(renderMarkdownReport(empty, [], ctx)).toContain("警告はありません。");
  });

  it("出力ワールドのコマンド設定と実験設定の扱いを示す（#639）", () => {
    const settings = "出力ワールドでコマンドとコマンドブロックを有効にした。生成したパックは安定版の Script API だけを使うため Beta APIs などの実験設定は不要で、変更していない";
    const enabledBetaApis = /Beta APIs[^。\n]*を有効にした/;
    const scope = describeScope(empty, ctx).processed;
    const markdown = renderMarkdownReport(empty, [], ctx);

    expect(scope.join("\n")).not.toMatch(enabledBetaApis);
    expect(markdown).not.toMatch(enabledBetaApis);
    expect(scope).toContain(settings);
    expect(markdown).toContain(`- ${settings}`);
  });
});

it("keeps omitted summon keys visible as caution on a runtime chain (#459)", () => {
  const omitted = 'summon NBT 未対応キー: Passengers';
  const input: ConvertReport = {...empty, commands: {
    ...report.commands!,
    commandBlocks: [{dimension: "minecraft:overworld", pos: [2, -60, 2], java: 'summon armor_stand ~ ~ ~ {Tags:["a"],Passengers:[]}', status: "unsupported", issues: [{severity: "unsupported", message: omitted}]}],
    chains: [{head: {dimension: "minecraft:overworld", pos: [2, -60, 2]}, blocks: [[2, -60, 2]], status: "runtime", reason: "test"}],
  }};
  const warnings = collectWarnings(input);
  expect(warnings).toContainEqual(expect.objectContaining({code: "CMD_SUMMON_NBT", severity: "caution", detail: omitted}));
  expect(renderMarkdownReport(input, warnings, ctx)).toContain("Passengers");
});

it("asks for an action when a summoned tool loses its blocks on a runtime chain (#1606)", () => {
  const lost = "summon の Item の壊せる・置けるブロックを再現できない: Item.tag.CanDestroy (理由)";
  const warnings = collectWarnings({...empty, commands: {
    ...report.commands!,
    commandBlocks: [{dimension: "minecraft:overworld", pos: [2, -60, 2], java: "summon item ~ ~ ~ {}", status: "unsupported", issues: [{severity: "unsupported", message: lost}]}],
    chains: [{head: {dimension: "minecraft:overworld", pos: [2, -60, 2]}, blocks: [[2, -60, 2]], status: "runtime", reason: "test"}],
  }});
  expect(warnings).toContainEqual(expect.objectContaining({code: "CMD_SUMMON_ITEM_ADVENTURE", severity: "action", detail: lost}));
});

it("classifies the dx/dy/dz touch warning from the selector rewrite (#580)", () => {
  const java = "execute as @a[x=1,y=2,z=3,dx=0,dy=0,dz=0] run say hi";
  const rewritten = rewriteSelectorString("@a[x=1,y=2,z=3,dx=0,dy=0,dz=0]");
  if (!rewritten.ok) throw new Error(rewritten.message);
  const input: ConvertReport = {...empty, commands: {
    ...report.commands!,
    commandBlocks: [{dimension: "minecraft:overworld", pos: [2, -60, 2], java, status: "rewritten", issues: rewritten.warnings.map(message => ({severity: "warning" as const, message}))}],
    chains: [{head: {dimension: "minecraft:overworld", pos: [2, -60, 2]}, blocks: [[2, -60, 2]], status: "native", reason: "test"}],
  }};
  expect(collectWarnings(input).filter(w => w.what === java)).toEqual([expect.objectContaining({code: "CMD_SELECTOR_VOLUME_TOUCH", severity: "caution", what: java})]);
});

it("classifies the name= warning from the selector rewrite, for entities other than players (#1210)", () => {
  const java = "execute as @e[name=Bessie] run say hi";
  const rewritten = rewriteSelectorString("@e[name=Bessie]"), players = rewriteSelectorString("@a[name=Bessie]");
  if (!rewritten.ok || !players.ok) throw new Error("rewrite failed");
  expect(players.warnings).toEqual([]);
  const input: ConvertReport = {...empty, commands: {
    ...report.commands!,
    commandBlocks: [{dimension: "minecraft:overworld", pos: [2, -60, 2], java, status: "rewritten", issues: rewritten.warnings.map(message => ({severity: "warning" as const, message}))}],
    chains: [{head: {dimension: "minecraft:overworld", pos: [2, -60, 2]}, blocks: [[2, -60, 2]], status: "native", reason: "test"}],
  }};
  expect(collectWarnings(input).filter(w => w.what === java)).toEqual([expect.objectContaining({code: "CMD_SELECTOR_NAME", severity: "caution"})]);
  const datapack: ConvertReport = {...empty, datapacks: {...empty.datapacks, diagnostics: [{pack: "p", path: "a", reason: "native rewrite changed", start: 0, end: 1, command: "say", error: rewritten.warnings[0]!}]}};
  expect(collectWarnings(datapack)).toEqual([expect.objectContaining({code: "DP_SELECTOR_NAME", severity: "caution"})]);
});

it.each([
  ["boss bar's approximated display (#949)", 'bossbar add a:b "x"', bossbarDisplayLoss, "CMD_BOSSBAR_DISPLAY"],
  ["changed cause of a damage (#962)", "damage @p 4", `${damageCauseLoss}minecraft:generic`, "CMD_DAMAGE_CAUSE"],
  ["approximated view of spectate (#1137)", "spectate @e[limit=1] @p", spectateViewLoss, "CMD_SPECTATE_VIEW"],
  ["attribute that BE does not show (#961)", "attribute @s gravity base set 0", `attribute gravity: ${(attributeSupport.gravity as {reason: string}).reason}`, "CMD_ATTRIBUTE"],
])("keeps the %s as a caution when its chain runs in the runtime", (_label, java, message, code) => {
  const input = (status: "runtime" | "unsupported"): ConvertReport => ({...empty, commands: {
    ...report.commands!,
    commandBlocks: [{dimension: "minecraft:overworld", pos: [2, -60, 2], java, status: "unsupported", issues: [{severity: "unsupported" as const, message}]}],
    chains: [{head: {dimension: "minecraft:overworld", pos: [2, -60, 2]}, blocks: [[2, -60, 2]], status, reason: "test"}],
  }});
  const codes = (status: "runtime" | "unsupported") => collectWarnings(input(status)).filter(w => w.code === code).map(w => w.severity);
  expect(codes("runtime")).toEqual(["caution"]);
  expect(codes("unsupported")).toEqual(["action"]);
});

it("classifies the rewrite warnings of data pack lines as cautions with their detail in Markdown (#835)", () => {
  const rewritten = rewriteSelectorString("@a[x=1,y=2,z=3,dx=0,dy=0,dz=0,limit=1]");
  if (!rewritten.ok) throw new Error(rewritten.message);
  expect(rewritten.warnings).toHaveLength(2);
  const input: ConvertReport = {...empty, datapacks: {...empty.datapacks, diagnostics: rewritten.warnings.map(error => ({
    pack: "p", path: "data/p/function/a.mcfunction:1", reason: "native rewrite changed", start: 0, end: 8, command: "say test", error,
  }))}};
  const warnings = collectWarnings(input);
  expect(warnings).toEqual([
    expect.objectContaining({code: "DP_SELECTOR_VOLUME_TOUCH", severity: "caution", area: "datapack", detail: rewritten.warnings[0], remedy: expect.stringContaining("dx・dz を 1 以上")}),
    expect.objectContaining({code: "DP_REWRITE_CHANGED", severity: "caution", area: "datapack", detail: rewritten.warnings[1]}),
  ]);
  const markdown = renderMarkdownReport(input, warnings, ctx);
  for (const warning of rewritten.warnings) expect(markdown).toContain(warning);
});

it("引き継がない大きさ・ルートテーブル・クッション・ボートの木材を、安定したコードと日本語でレポートに出す（#856）", () => {
  const field = (type: string, field: string, reason: string) => ({ type, dimension: "minecraft:overworld", pos: { x: 0, y: 64, z: 0 }, field, reason });
  const input: ConvertReport = { ...empty, entities: { scheduled: 4, skipped: [], fields: [
    field("minecraft:cat", "scale", "大きさ（scale 属性）の復元は未対応: 基礎値 1.3"),
    field("minecraft:chest_minecart", "LootTable", "中身のルートテーブルの復元は未対応: minecraft:chests/abandoned_mineshaft"),
    field("minecraft:cushion", "color", "クッションの色の復元は未対応: brown"),
    field("minecraft:cushion", "block_pos", "クッションの設置座標の復元は未対応: 0 64 0"),
    field("minecraft:boat", "Type", "ボートの木材の復元は未対応: cherry"),
  ] } };
  const warnings = collectWarnings(input);
  expect(warnings.map(w => [w.code, w.severity, w.what])).toEqual([
    ["ENTITY_SCALE", "caution", "minecraft:cat の scale"], ["ENTITY_LOOT_TABLE", "caution", "minecraft:chest_minecart の LootTable"],
    ["ENTITY_CUSHION", "caution", "minecraft:cushion の color"], ["ENTITY_CUSHION", "caution", "minecraft:cushion の block_pos"],
    ["ENTITY_BOAT_TYPE", "caution", "minecraft:boat の Type"],
  ]);
  const md = renderMarkdownReport(input, warnings, ctx);
  for (const w of warnings) {
    expect(isJapanese(w.message)).toBe(true);
    expect(md).toContain(w.message);
    expect(md).toContain(w.detail);
  }
});

describe("エンティティの初期状態の理由（#665）", () => {
  // initialEntityKeys の全キーに、未対応・近似・不正値を作る値を入れ、prepareEntityInitialState が返し得る理由を集める。
  const values: NbtTag[] = [nbt.byte(1), nbt.float(10), nbt.float(0), nbt.string("x"), nbt.string("{bad"), nbt.string('{"selector":"@p"}'),
    nbt.compound({selector: nbt.string("@p")}), nbt.compound({text: nbt.string("a")})];
  const issues = new Map<string, InitialStateIssue>();
  for (const key of Object.keys(initialEntityKeys)) for (const value of values) for (const type of ["minecraft:zombie", "minecraft:armor_stand", "minecraft:tadpole"])
    for (const format of ["snbt", "json"] as const) {
      for (const issue of prepareEntityInitialState(type, nbt.compound({[key]: value}), format).issues) issues.set(issue.reason, issue);
    }
  const all = [...issues.values()];

  it("全キーの未対応・近似・不正値を集めている", () => {
    expect(new Set(all.map(issue => issue.field))).toEqual(new Set(Object.keys(initialEntityKeys).filter(key => key !== "IsBaby"))); // IsBaby is applied or, as in Java, ignored
    expect(all.some(issue => issue.approximation)).toBe(true);
    for (const pattern of [/^Health: expected/, /implemented for armor stands only$/, /expected an integer boolean$/, /^CustomName: invalid legacy JSON/, /^CustomName: legacy entity NBT requires/, /^unsupported entity NBT: CustomName/]) {
      expect(all.map(issue => issue.reason)).toContainEqual(expect.stringMatching(pattern));
    }
  });

  it("保存エンティティの理由は UNCLASSIFIED にならない", () => {
    const fields = all.map(issue => ({ type: "minecraft:zombie", dimension: "minecraft:overworld", pos: { x: 0, y: 64, z: 0 }, field: issue.field, reason: issue.reason }));
    const warnings = collectWarnings({ ...empty, entities: { scheduled: 1, skipped: [], fields } });
    expect(warnings).toHaveLength(all.length);
    for (const w of warnings) {
      expect(w.code, w.detail).not.toBe("UNCLASSIFIED");
      expect(w.code, w.detail).not.toBe("ENTITY_FIELD");
      expect(isJapanese(w.message)).toBe(true);
    }
    expect(warnings.find(w => w.detail?.startsWith("Health: clamped"))).toMatchObject({ code: "ENTITY_HEALTH_APPROXIMATED", severity: "caution" });
    expect(warnings.find(w => w.detail?.startsWith("NoAI:"))).toMatchObject({ code: "ENTITY_STATE_UNSUPPORTED", message: expect.stringContaining("AI の停止（NoAI）") });
  });

  it("召喚の NBT の未対応・近似キーは注意として分類する", () => {
    const commandBlocks = all.map((issue, i) => ({ dimension: "minecraft:overworld", pos: [i, -60, 0] as [number, number, number], java: `summon zombie ~ ~ ~ {${issue.field}:1b}`,
      status: "unsupported" as const, issues: [{ severity: "unsupported" as const, message: initialStateWarning(issue) }] }));
    const warnings = collectWarnings({ ...empty, commands: { ...report.commands!, commandBlocks, chains: [], hazards: [] } });
    expect(warnings).toHaveLength(all.length);
    for (const [i, w] of warnings.entries()) {
      expect(w).toMatchObject({ code: all[i]!.approximation ? "CMD_SUMMON_NBT_APPROXIMATED" : "CMD_SUMMON_NBT", severity: "caution" });
    }
  });
});

describe("mannequin と装備の理由（#1301）", () => {
  // core が返しうる理由の一覧そのもの。返す値の型がこの一覧に限るため、理由を足すとここを通る。
  const own = Object.values(mannequinReasons);
  const reasons = [...own, ...Object.values(equipmentReasons).map(reason => reason("minecraft:stick"))];
  const classify = (list: string[]) => collectWarnings({ ...empty, entities: { scheduled: 1, skipped: [],
    fields: list.map(reason => ({ type: "minecraft:mannequin", dimension: "minecraft:overworld", pos: { x: 0, y: 64, z: 0 }, field: "x", reason })) } });

  it("一覧の理由は全部、日本語の警告コードになる", () => {
    const warnings = classify(reasons);
    expect(warnings.map(w => w.detail)).toEqual(reasons);
    for (const w of warnings) {
      expect(["UNCLASSIFIED", "ENTITY_FIELD"], w.detail).not.toContain(w.code);
      expect(isJapanese(w.message)).toBe(true);
    }
    for (const w of classify(own)) expect(w.code, w.detail).toMatch(/^ENTITY_(MANNEQUIN_|EQUIPMENT$)/);
    expect(classify([mannequinReasons.profile, mannequinReasons.attribute]).map(w => w.code)).toEqual(["ENTITY_MANNEQUIN_SKIN", "ENTITY_MANNEQUIN_ATTRIBUTE"]);
  });

  it("読み取れない召喚の NBT の理由は全部 CMD_SUMMON_INVALID になる", () => {
    for (const reason of Object.values(summonShapeErrors)) expect(classifyReason("command_block", reason)?.code, reason).toBe("CMD_SUMMON_INVALID");
  });

  it("保存された mannequin の変換が返す理由は一覧にある", () => {
    const text = nbt.string("x"), items = (value: NbtTag) => nbt.compound({ equipment: value });
    const sources = [
      nbt.compound({ pose: text, attributes: nbt.list("compound", [nbt.compound({ id: nbt.string("minecraft:armor") }), nbt.compound({ id: nbt.string("minecraft:scale"), base: nbt.double(3) })]), profile: nbt.compound({}) }),
      nbt.compound({ attributes: text }), items(text), items(nbt.compound({ head: text, mainhand: nbt.compound({}) })),
      items(nbt.compound({ mainhand: nbt.compound({ id: nbt.string("minecraft:stick"), count: nbt.int(1), components: nbt.compound({ "minecraft:damage": nbt.int(1), "minecraft:custom_name": text }) }) })),
      items(nbt.compound({ mainhand: nbt.compound({ id: nbt.string("demo:stick"), count: nbt.int(1) }) })),
    ];
    const seen = new Set(sources.flatMap(source => prepareEntityInitialState("minecraft:mannequin", source).issues.map(issue => issue.reason)));
    expect(seen).toEqual(new Set([...own, equipmentReasons.extraData("minecraft:stick"), equipmentReasons.slotOrCount("demo:stick")]));
  });
});

describe("表示エンティティの召喚の理由（#714）", () => {
  const runtimeReason = "display summon uses runtime initialization";
  const cases = ["text_display", "item_display", "block_display"].map(type => ({ type, issues: [...displayWarnings(`minecraft:${type}`, nbt.compound({ Tags: nbt.list("string", [nbt.string("a")]) })), runtimeReason] }));
  const run = (status: "runtime" | "unsupported" | "none") => {
    const commandBlocks = cases.map(({ type, issues }, i) => ({ dimension: "minecraft:overworld", pos: [i, -60, 0] as [number, number, number], java: `summon ${type} ~ ~ ~ {Tags:["a"]}`,
      status: "unsupported" as const, issues: issues.map(message => ({ severity: "unsupported" as const, message })) }));
    const chains = status === "none" ? [] : commandBlocks.map(b => ({ head: { dimension: b.dimension, pos: b.pos }, blocks: [b.pos], status, reason: "test" }));
    return collectWarnings({ ...empty, commands: { ...report.commands!, commandBlocks, chains, hazards: [] } }).filter(w => w.area === "command_block");
  };

  it("3 種の英語の理由を日本語の警告コードに分類する", () => {
    const warnings = run("runtime");
    expect(warnings).toHaveLength(cases.flatMap(c => c.issues).length);
    for (const w of warnings) {
      expect(w.code, w.detail).not.toBe("UNCLASSIFIED");
      expect(isJapanese(w.message)).toBe(true);
    }
    expect(new Set(warnings.map(w => w.code))).toEqual(new Set(["CMD_DISPLAY_RUNTIME", "CMD_DISPLAY_APPROXIMATED", "CMD_DISPLAY_TEXT_APPROXIMATED"]));
    expect(warnings.filter(w => w.code === "CMD_DISPLAY_TEXT_APPROXIMATED").map(w => w.what)).toEqual(['summon text_display ~ ~ ~ {Tags:["a"]}']);
  });

  it.each(["runtime", "unsupported", "none"] as const)("チェーンが %s でも見た目の近似は注意、ランタイム初期化はランタイムなら情報・それ以外は要対応", status => {
    const warnings = run(status);
    expect(warnings.every(w => w.code !== "UNCLASSIFIED")).toBe(true);
    for (const w of warnings) {
      if (w.code === "CMD_DISPLAY_RUNTIME") expect(w).toMatchObject({ severity: status === "runtime" ? "info" : "action", remedy: status === "runtime" ? "不要" : expect.stringContaining("ランタイム") });
      else expect(w.severity, w.code).toBe("caution");
    }
  });
});

describe("trigger の入力の案内（#724）", () => {
  it("trigger の目的変数があれば /je2be:trigger の入力を案内する", async () => {
    const { triggerObjectives } = await import("./convert.ts");
    expect(triggerObjectives([{ objective: "saved", criterion: "trigger", scores: [] }, { objective: "d", criterion: "dummy", scores: [] }],
      [], ["execute as @a run scoreboard objectives add menu trigger", "/scoreboard objectives add slash trigger \"名前\"",
        "scoreboard objectives add plain dummy", "say scoreboard objectives add said trigger", "scoreboard objectives add late triggered"])).toEqual(["menu", "saved", "slash"]);
    // 解析済みの命令からは命令の構造で拾い、文章とマクロの穴（仮の値が入る）は拾わない（#784）。
    const argument = (parser: string, children?: Record<string, CommandTreeNode>): CommandTreeNode => ({ type: "argument", parser, executable: true, ...(children && { children }) });
    const literal = (children: Record<string, CommandTreeNode>): CommandTreeNode => ({ type: "literal", children });
    const parser = new CommandParser({ type: "root", children: {
      say: literal({ message: argument("minecraft:message") }),
      execute: literal({ run: { type: "literal" } }),
      scoreboard: literal({ objectives: literal({ add: literal({ objective: { ...argument("brigadier:string", { criteria: argument("minecraft:objective_criteria") }), properties: { type: "word" } } }) }) }),
    } }, { textFormat: "snbt", version: "26.3" });
    const line = (source: string) => {
      const parsed = parser.parse(source);
      if (!parsed.ok) throw Error(parsed.error.message);
      return serializeCommandIR({ grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(source, parsed.nodes) });
    };
    const template = compileMacroTemplate(parser, "$scoreboard objectives add $(name) trigger", "26.3");
    if (!template.ok) throw Error(template.reason);
    const macro = serializeCommandIR({ grammarVersion: "26.3", textFormat: "snbt", ir: template.ir });
    expect(triggerObjectives([], { packs: [{ functions: { "a:b": [macro, line("say scoreboard objectives add said trigger"),
      line("scoreboard objectives add direct trigger"), line("execute run scoreboard objectives add nested trigger"), line("scoreboard objectives add d dummy")] } }] })).toEqual(["direct", "nested"]);
    const withTriggers: ConvertReport = { ...empty, scores: { ...empty.scores, triggers: ["menu"] } };
    const warnings = collectWarnings(withTriggers);
    expect(warnings).toMatchObject([{ code: "SCORE_TRIGGER_INPUT", severity: "caution", area: "score", where: "スコア menu", what: "/trigger menu" }]);
    const md = renderMarkdownReport(withTriggers, warnings, ctx);
    expect(md).toContain("## プレイヤー向けの案内");
    expect(md).toContain("`/je2be:trigger <名前> [add|set <値>]`");
    expect(describeScope(withTriggers, ctx).processed.join("\n")).toContain("/je2be:trigger");
    expect(renderMarkdownReport(empty, [], ctx)).not.toContain("je2be:trigger");
  });
});

it("reports saved forceload losses with chunk counts and bounds in JSON and Markdown", () => {
  const report: ConvertReport = {...empty, savedForceload: {areas: 10, scheduled: 300, errors: [], omitted: [
    {dimension: "minecraft:overworld", reason: "capacity", count: 24, min: {x: -50, z: 11}, max: {x: -3, z: 12}},
    {dimension: "fixture:custom", reason: "custom_dimension", count: 2, min: {x: 0, z: -9}, max: {x: 0, z: -8}},
  ]}};
  const warnings = collectWarnings(report);
  expect(JSON.parse(JSON.stringify(warnings))).toMatchObject([
    {code: "FORCELOAD_CAPACITY", area: "forceload", where: "minecraft:overworld のチャンク範囲 (-50, 11)〜(-3, 12)", what: "保存済み forceload 24 チャンク"},
    {code: "FORCELOAD_CUSTOM_DIMENSION", area: "forceload", where: "fixture:custom のチャンク範囲 (0, -9)〜(0, -8)", what: "保存済み forceload 2 チャンク"},
  ]);
  const markdown = renderMarkdownReport(report, warnings, ctx);
  expect(markdown).toContain("合計 300 チャンク");
  expect(markdown).toContain("(-50, 11)〜(-3, 12)");
  expect(markdown).toContain("カスタムディメンションのため");
  expect(markdown).toContain("保存済み forceload 2 チャンク");
});

describe("対処の区分と大量の警告の要約（#643）", () => {
  const datapackWarnings = (entries: [string, number][]) => collectWarnings({ ...empty, datapacks: { ...empty.datapacks, diagnostics:
    entries.flatMap(([reason, n]) => Array.from({ length: n }, (_, i) => ({ pack: "p", path: `data/p/function/a.mcfunction:${i + 1}`, reason, command: `${reason} ${i + 1}` }))) } });
  const rows = (md: string, code: string) => md.slice(md.indexOf("## 詳細")).split("\n").filter(line => line.endsWith(`| ${code} |`));

  it("対処の文から区分を決める", () => {
    const kind = (area: WarningArea, reason: string) => remedyKind({ severity: "action", remedy: classifyReason(area, reason)!.remedy });
    for (const reason of ["command parse failed", "invalid tag JSON", "function tag cycle", "predicate unsupported", "execute on target unsupported"]) expect(kind("datapack", reason), reason).toBe("java");
    // 該当箇所を調べる案内だけの対処は、直す内容が決まっていない。
    for (const reason of ["entity NBT unsupported", "execute step unsupported", "runtime command unsupported", "item command unsupported", "item condition unsupported", "click event unsupported", "advancement trigger unsupported", "native rewrite unsupported"]) {
      expect(kind("datapack", reason), reason).toBe("converter");
    }
    expect(kind("chain", "チェーンの構成が未対応: x")).toBe("java");
    for (const relation of ["target", "attacker"]) expect(kind("chain", `unsupported execute on ${relation} (stable Script API)`)).toBe("java");
    for (const rule of Object.values(HAZARD_RULES)) expect(remedyKind(rule), rule.code).toBe("java");
    expect(remedyKind({ severity: "caution", remedy: UNDECIDED })).toBe("converter");
    expect(remedyKind({ severity: "info", remedy: "不要" })).toBe("none");
  });

  it("Java 側で対処できる項目を、件数の多い変換器の対応待ちより先に出す", () => {
    const warnings = datapackWarnings([["entity NBT unsupported", 3], ["native rewrite unsupported", 5], ["command parse failed", 2]]);
    const md = renderMarkdownReport(empty, warnings, ctx);
    const summary = md.split("\n").filter(line => /^\| (Java 側で対処可|変換器の対応待ち) \|/.test(line)).map(line => line.split(" | ").slice(0, 4).join(" | "));
    expect(summary).toEqual(["| Java 側で対処可 | 要対応 | DP_PARSE_FAILED | 2", "| 変換器の対応待ち | 要対応 | DP_NATIVE_UNSUPPORTED | 5", "| 変換器の対応待ち | 要対応 | DP_ENTITY_NBT | 3"]);
    expect(md).toContain("Java 側で対処できるものは 2 件、変換器の対応待ちは 8 件です。");
    const java = md.indexOf("### Java 側で対処できる項目（2 件）"), converter = md.indexOf("### 変換器の対応待ち（対処は未定）（8 件）");
    expect(java).toBeGreaterThan(0);
    expect(converter).toBeGreaterThan(java);
    expect(md.slice(java, converter)).toContain("`command parse failed 1`");
    expect(md.slice(java, converter)).not.toContain("DP_ENTITY_NBT");
    expect(md).not.toMatch(/ほか \d+ 件/);
  });

  it("上限を超えた同じコードの警告を先頭の行と省略行にまとめ、元の一覧は変えない", () => {
    const total = 6000;
    const warnings = datapackWarnings([["entity NBT unsupported", total], ["command parse failed", MARKDOWN_ROWS_PER_CODE + 1], ["native rewrite unsupported", MARKDOWN_ROWS_PER_CODE]]);
    const before = JSON.stringify(warnings);
    const md = renderMarkdownReport(empty, warnings, ctx);
    const nbt = rows(md, "DP_ENTITY_NBT");
    expect(nbt).toHaveLength(MARKDOWN_ROWS_PER_CODE + 1);
    expect(nbt[0]).toContain("a.mcfunction:1 |");
    expect(nbt.at(-1)).toBe(`| ほか ${total - MARKDOWN_ROWS_PER_CODE} 件（全件は JSON レポートを参照） | — | — | — | DP_ENTITY_NBT |`);
    expect(rows(md, "DP_PARSE_FAILED").at(-1)).toContain("ほか 1 件");
    expect(rows(md, "DP_NATIVE_UNSUPPORTED")).toHaveLength(MARKDOWN_ROWS_PER_CODE);
    expect(md).toContain(`| DP_ENTITY_NBT | ${total} |`);
    expect(md.split("\n").length).toBeLessThan(150);
    expect(JSON.stringify(warnings)).toBe(before);
    expect(warnings).toHaveLength(total + 2 * MARKDOWN_ROWS_PER_CODE + 1);
  });

  it("値で文が変わるコードの理由は、最も多い文と種類数にまとめる", () => {
    const warning = (message: string): ReportWarning => ({ code: "ENTITY_STATE_UNSUPPORTED", severity: "caution", area: "entity", where: "x", message, remedy: UNDECIDED });
    expect(renderMarkdownReport(empty, [warning("甲"), warning("乙"), warning("乙")], ctx)).toContain("| ENTITY_STATE_UNSUPPORTED | 3 | 乙（ほか 1 種類の理由） |");
  });

  it("大量の分類できない英語の理由も Markdown に出さない", () => {
    const md = renderMarkdownReport(empty, collectWarnings({ ...empty, datapacks: { ...empty.datapacks, diagnostics: Array.from({ length: 50 }, () => ({ pack: "p", path: "x", reason: "brand new internal reason" })) } }), ctx);
    expect(md).not.toContain("brand new internal reason");
    expect(md).toContain("| 変換器の対応待ち | 要対応 | UNCLASSIFIED | 50 |");
  });
});

it("reports unsupported pack filters with the affected patterns in JSON and Markdown (#858)", () => {
  const detail = '遮断ルール [{"namespace":"minecraft","path":"^(advancement|recipe)/.*"}]';
  const report: ConvertReport = { ...empty, datapacks: { ...empty.datapacks, diagnostics: [
    { pack: "example.zip", path: "pack.mcmeta", reason: "pack filter unsupported", error: detail },
  ] } };
  const warnings = collectWarnings(report);
  expect(JSON.parse(JSON.stringify({ warnings })).warnings).toMatchObject([{
    code: "DP_FILTER", severity: "action", area: "datapack", where: "example.zip pack.mcmeta", detail,
    message: expect.stringContaining("filter.block"),
    remedy: expect.stringContaining("対象パターンを確認"),
  }]);
  const markdown = renderMarkdownReport(report, warnings, ctx);
  expect(markdown).toContain("| example.zip pack.mcmeta |");
  expect(markdown).toContain("^(advancement\\|recipe)/.*");
  expect(markdown).toContain("| DP_FILTER |");
});

it("reports custom dimension folders and function lines that use them in JSON and Markdown (#656)", () => {
  const report: ConvertReport = {...empty,
    customDimensions: [{dimension: "fixture:room", regionFiles: 2, entityFiles: 1}],
    datapacks: {...empty.datapacks, diagnostics: [
      {pack: "p", path: "data/p/function/a.mcfunction:1", reason: lineRejectionReasons.dimension, command: "execute in fixture:room run say", error: "unsupported dimension: fixture:room"},
      {pack: "p", path: "data/p/function/a.mcfunction:2", reason: "custom dimension condition never matches", command: "execute if dimension fixture:room run say", error: "fixture:room"},
    ]},
  };
  const warnings = collectWarnings(report);
  expect(JSON.parse(JSON.stringify(warnings))).toMatchObject([
    {code: "DP_CUSTOM_DIMENSION", severity: "action", area: "datapack", where: "p data/p/function/a.mcfunction:1", what: "execute in fixture:room run say"},
    {code: "DP_CUSTOM_DIMENSION_CONDITION", severity: "caution", area: "datapack", where: "p data/p/function/a.mcfunction:2"},
    {code: "WORLD_CUSTOM_DIMENSION", severity: "action", area: "dimension", where: "fixture:room", what: "地形の領域ファイル 2 個、エンティティの領域ファイル 1 個"},
  ]);
  const markdown = renderMarkdownReport(report, warnings, ctx);
  for (const code of ["DP_CUSTOM_DIMENSION", "DP_CUSTOM_DIMENSION_CONDITION", "WORLD_CUSTOM_DIMENSION"]) expect(markdown).toContain(`| ${code} |`);
  expect(markdown).toContain("要対応: ディメンション（1 件）");
});

it("reports bundled resource packs and generated structures in JSON and Markdown (#669)", () => {
  const report: ConvertReport = {...empty,
    resourcePacks: [{file: "resources.zip", bytes: 217435}],
    generatedStructures: [{namespace: "demo", directory: "generated/demo/structures", files: ["hall.nbt", "room.nbt"]}],
  };
  const warnings = collectWarnings(report);
  expect(JSON.parse(JSON.stringify(warnings))).toMatchObject([
    {code: "WORLD_RESOURCE_PACK", severity: "action", area: "world_file", where: "resources.zip", what: "同梱リソースパック（217435 バイト）"},
    {code: "WORLD_GENERATED_STRUCTURES", severity: "action", area: "world_file", where: "generated/demo/structures/", what: "構造物ファイル（.nbt）2 個"},
  ]);
  for (const w of warnings) { expect(isJapanese(w.message)).toBe(true); expect(isJapanese(w.remedy)).toBe(true); }
  const markdown = renderMarkdownReport(report, warnings, ctx);
  for (const code of ["WORLD_RESOURCE_PACK", "WORLD_GENERATED_STRUCTURES"]) expect(markdown).toContain(`| ${code} |`);
  expect(markdown).toContain("構造物ファイル（.nbt）2 個");
  expect(markdown).toContain("ワールド同梱ファイル");
  expect(markdown).not.toContain("UNCLASSIFIED");
});

it("reports LOAD structure blocks whose template, settings, trigger or contents cannot be reproduced (#1048, #1067)", () => {
  const loadBlocks = (["template", "settings", "trigger", "lost", "approximated"] as const).map(kind => ({kind, where: `minecraft:overworld 1 2 3`, subject: `probe:${kind}`, reason: `理由 ${kind}`}));
  const commands = {textFormat: "snbt" as const, counts: {kept: 0, rewritten: 0, unsupported: 0, invalid: 0}, commandBlocks: [], chains: [], hazards: [], loadBlocks};
  const report = {...empty, commands} as unknown as ConvertReport;
  const warnings = collectWarnings(report);
  expect(warnings.map(w => [w.code, w.severity, w.what])).toEqual([
    ["LOAD_TEMPLATE_UNAVAILABLE", "action", "probe:template"], ["LOAD_BLOCK_UNSUPPORTED", "action", "probe:settings"], ["LOAD_TRIGGER_UNSUPPORTED", "action", "probe:trigger"],
    ["LOAD_CONTENTS_UNSUPPORTED", "action", "probe:lost"], ["LOAD_CONTENTS_APPROXIMATED", "caution", "probe:approximated"],
  ]);
  const markdown = renderMarkdownReport(report, warnings, ctx);
  for (const {code} of warnings) expect(markdown).toContain(`| ${code} |`);
  expect(markdown).not.toContain("UNCLASSIFIED");
});

it("lists every warning code of the report for the documentation (#744)", () => {
  const listed = new Set(reportCodes().map(one => one.code));
  const modules = readdirSync(new URL("./convert-report/", import.meta.url)).map(name => `./convert-report/${name}`);
  const written = [...modules, "./initial-game-rules.ts"].flatMap(path => [...source(path).matchAll(/\bcode: "([A-Z_]+)"/g)].map(match => match[1]!));
  expect(written.length).toBeGreaterThan(100);
  expect([...new Set(written)].filter(code => !listed.has(code))).toEqual([]);
  expect(reportCodes().filter(one => !isJapanese(one.message))).toEqual([]);
});

it("既定から変えられたワールドボーダーを、ディメンションごとに JSON と Markdown へ出す (#867)", () => {
  const report: ConvertReport = { ...empty, worldBorders: [
    { dimension: "minecraft:overworld", source: "data/world_border.dat", size: 10000, centerX: 12.5, centerZ: -33.5, lerpTarget: 500, lerpTime: 1000 },
    { dimension: "minecraft:the_nether", source: "DIM-1/data/world_border.dat", size: 130, centerX: 0, centerZ: 0, lerpTarget: 130, lerpTime: 0 },
    { source: "level.dat Data.BorderSize", size: 200, centerX: 0, centerZ: 0, lerpTarget: 200, lerpTime: 0 },
  ] };
  const warnings = collectWarnings(report);
  expect(JSON.parse(JSON.stringify(warnings))).toMatchObject([
    { code: "WORLD_BORDER_UNSUPPORTED", area: "world_setting", severity: "action", where: "data/world_border.dat",
      what: "minecraft:overworld のワールドボーダー（直径 10000、中心 (12.5, -33.5)、直径 500 へ変化中）" },
    { code: "WORLD_BORDER_UNSUPPORTED", area: "world_setting", severity: "action", where: "DIM-1/data/world_border.dat",
      what: "minecraft:the_nether のワールドボーダー（直径 130、中心 (0, 0)）" },
    { code: "WORLD_BORDER_UNSUPPORTED", where: "level.dat Data.BorderSize", what: "全ディメンション のワールドボーダー（直径 200、中心 (0, 0)）" },
  ]);
  const markdown = renderMarkdownReport(report, warnings, ctx);
  expect(markdown).toContain("WORLD_BORDER_UNSUPPORTED");
  expect(markdown).toContain("DIM-1/data/world_border.dat");
  expect(collectWarnings(empty)).toEqual([]);
});
