// Capability inspection only: never execute corpus commands or publish runtime diagnostics.
import {
  compileModifier, entityConditionRejection, entityStorePathRejection, entitySelectorNbtRejection,
  entityNbtRejection, entityTarget, evaluatesInRuntime, itemCommandRejection, itemConditionRejection,
  lecternPlacement, lecternJavaVersion, nativeBlockConditionSource, normalizeCommandIR, prepareClickText,
  prepareSignPlacement, rewriteCommand, rewriteNativeCommand, setIrTextFormat, toCommandIR,
  readPredicate, predicateProblems, readAdvancementDefinition,
  type CommandIR, type ExecutionHost, type RewriteContext,
} from "@je2be/core";

// Checked against OPEN issues and their milestones on 2026-12-03. Do not use compatibility.jsonl's
// historical owners (some are closed). Unmapped failures explicitly request a new issue.
export const runtimeReasons = {
  grammar: ["文法なし・版の候補で不一致", 0, 0],
  syntax: ["構文不受理", 0, 0], normalization: ["旧版の意味の正規化が未対応", 0, 0],
  macro: ["マクロの具体値がなく判定できない", 1, 452],
  selectorBox: ["中核セレクタの dx/dy/dz", 1, 577],
  selectorOther: ["中核セレクタの回転・level・type タグ", 1, 581],
  selector: ["その他の中核セレクタ", 0, 0],
  entityNbt: ["エンティティ NBT の未対応の投影・操作", 2, 492],
  blockArguments: ["function with block のホスト読み出しなし", 0, 0],
  entityArguments: ["function with entity のホスト読み出しなし", 1, 465],
  execute: ["execute の中核・ホストが未対応", 2, 179],
  blockRead: ["ブロック条件・読み込み状態・heightmap が未対応", 1, 470],
  blockNbt: ["ブロック命令・ID・状態・NBT が未対応", 0, 0],
  item: ["アイテム操作・条件・コンポーネントが未対応", 2, 180],
  click: ["クリックの変換が未対応", 2, 178],
  sound: ["サウンドの委譲が未対応", 2, 189], particle: ["粒子の委譲が未対応", 2, 188],
  summon: ["summon の状態・NBT の委譲が未対応", 1, 460],
  summonTags: ["summon の Tags・Rotation が未対応", 1, 459],
  summonDisplay: ["summon の表示エンティティが未対応", 1, 461],
  summonMarker: ["summon の marker が未対応", 1, 500],
  summonInteraction: ["summon の interaction が未対応", 1, 491],
  summonType: ["summon のエンティティ種別が未対応", 2, 182],
  scoreDisplay: ["scoreboard の表示・設定が未対応", 1, 386],
  score: ["scoreboard の未対応の形（要 Issue 化）", 0, 0],
  native: ["中核の受け手・BE 委譲がない命令", 2, 179],
  predicate: ["predicate の条件が未対応", 2, 582],
  predicateEquipment: ["predicate の equipment が未対応", 2, 582],
  predicateEffects: ["predicate の effects が未対応", 2, 582],
  predicateScores: ["predicate の entity_scores が未対応", 2, 582],
  advancement: ["進捗の自動達成条件が未対応", 2, 176],
  definitionInvalid: ["定義の形式・JSON が不正", 0, 0],
} as const;
export type RuntimeReason = keyof typeof runtimeReasons;
export type RuntimeVerdict = {handled: true; route: "core" | "host"} | {handled: false; reason: RuntimeReason};
const fail = (reason: RuntimeReason): RuntimeVerdict => ({handled: false, reason});
// Only presence is inspected by compileModifier. These functions must never be called.
const unused = (): never => { throw Error("coverage must not execute commands"); };
const host: ExecutionHost = {
  entities: unused, readBlock: unused, relatedEntities: unused, writeEntityTransform: unused,
  blockNbtStore: unused, nativeBlockConditions: true, matchBlock: unused,
  isLoaded: unused, readBiome: unused,
};
function selectorReason(ir: CommandIR, terminal: boolean): RuntimeReason | undefined {
  const nodes = [...ir.context.flatMap(step => step.nodes), ...(terminal ? ir.command?.nodes ?? [] : [])];
  for (const {value} of nodes) {
    if (value?.kind !== "selector" || entityTarget(value)) continue;
    if (value.selector.arguments.some(a => ["dx", "dy", "dz"].includes(a.key))) return "selectorBox";
    if (value.selector.arguments.some(a => ["x_rotation", "y_rotation", "level"].includes(a.key) || a.key === "type" && a.value.kind === "resource" && a.value.tag)) return "selectorOther";
    return "selector";
  }
}
export function runtimeCommandCoverage(source: string, ctx?: RewriteContext): RuntimeVerdict {
  if (source.trim().startsWith("$")) return fail("macro");
  if (!ctx) return fail("grammar");
  const parsed = ctx.parser.parse(source.trim());
  if (!parsed.ok) return fail("syntax");
  // Use the same trimmed source as the parser for node offsets.
  const normalized = normalizeCommandIR(toCommandIR(source.trim(), parsed.nodes), ctx.sourceVersion ?? ctx.parser.options.version ?? "26.3");
  if (!normalized.ok) return fail("normalization");
  setIrTextFormat(normalized.ir, ctx.parser.options.textFormat);
  return assess(normalized.ir, ctx);
}
function assess(ir: CommandIR, ctx: RewriteContext): RuntimeVerdict {
  if (entitySelectorNbtRejection(ir)) return fail("entityNbt");
  const selection = selectorReason(ir, false);
  if (selection) return fail(selection);
  for (const step of ir.context) {
    if (entityConditionRejection(step) || entityStorePathRejection(step)) return fail("entityNbt");
    if (["if", "unless"].includes(step.kind) && step.nodes[0]?.name === "items" && itemConditionRejection(step.nodes, ctx.mappings)) return fail("item");
    if (["if", "unless"].includes(step.kind) && ["block", "blocks"].includes(step.nodes[0]?.name ?? "")) {
      if (!ir.command) return fail("blockRead");
      const native = rewriteCommand(nativeBlockConditionSource(step, ir.source), ctx);
      if (native.status !== "rewritten" && native.status !== "unchanged") return fail("blockRead");
    }
    if (!compileModifier(step, host, ctx.parser.options.textFormat)) {
      return fail(step.nodes[0]?.name === "loaded" || step.nodes[0]?.name === "biome" || step.kind === "positioned" && step.nodes[0]?.name === "over" ? "blockRead" : "execute");
    }
  }
  if (ir.command?.run) return assess(ir.command.run, ctx);
  if (prepareClickText(ir, ctx).length) return fail("click");
  const sign = prepareSignPlacement(ir, ctx);
  if (sign && "reason" in sign) return fail("blockNbt");
  const lectern = lecternPlacement(ir.command);
  if (lectern && ("reason" in lectern || (ctx.sourceVersion ?? ctx.parser.options.version) !== lecternJavaVersion)) return fail("blockNbt");
  // The bundled host has placeSign/placeLectern but no writeBlock. Ordinary setblock must
  // pass the native rewriter even though evaluatesInRuntime also supports a writeBlock host.
  const core = !!sign && "placement" in sign || !!lectern && !("reason" in lectern)
    || ir.command?.name !== "setblock" && evaluatesInRuntime(ir);
  if (core || ["data", "scoreboard", "advancement", "function", "schedule", "trigger"].includes(ir.command?.name ?? "")) {
    const selection = selectorReason(ir, true);
    if (selection) return fail(selection);
  }
  if (entityNbtRejection(ir)) return fail("entityNbt");
  if (itemCommandRejection(ir, ctx.mappings)) return fail("item");
  if (ir.command?.name === "function" && ir.command.nodes[1]?.name === "with") {
    if (ir.command.nodes[2]?.name === "entity") return fail("entityArguments");
    if (ir.command.nodes[2]?.name === "block") return fail("blockArguments");
  }
  if (core || !ir.command) return {handled: true, route: "core"};
  const native = rewriteNativeCommand(ir.source, ctx);
  if (native.status === "unchanged" || native.status === "rewritten") return {handled: true, route: "host"};
  switch (ir.command.name) {
    case "playsound": case "stopsound": return fail("sound");
    case "particle": return fail("particle");
    case "summon": {
      const entity = ir.command.nodes[0]?.value;
      if (entity?.kind === "resource") {
        if (entity.id === "minecraft:marker") return fail("summonMarker");
        if (entity.id === "minecraft:interaction") return fail("summonInteraction");
        if (["minecraft:text_display", "minecraft:item_display", "minecraft:block_display"].includes(entity.id)) return fail("summonDisplay");
      }
      const nbt = ir.command.nodes.find(n => n.value?.kind === "nbt")?.value;
      if (nbt?.kind === "nbt" && nbt.value.type === "compound" && nbt.value.value.size) {
        return fail([...nbt.value.value.keys()].every(k => ["Tags", "Rotation"].includes(k)) ? "summonTags" : "summon");
      }
      return fail("summonType");
    }
    case "scoreboard": return fail(ir.command.nodes[0]?.name === "objectives" || ir.command.nodes[1]?.name === "display" ? "scoreDisplay" : "score");
    case "setblock": case "fill": case "data": return fail("blockNbt");
    default: return fail("native");
  }
}
export function runtimeDefinitionCoverage(kind: "predicate" | "advancement", raw: unknown, ctx: RewriteContext): RuntimeReason[] {
  if (kind === "predicate") return [...new Set(predicateProblems(readPredicate(raw, ctx.mappings)).map((problem): RuntimeReason => {
    switch (problem) {
      case "unsupported field equipment": return "predicateEquipment";
      case "unsupported field effects": return "predicateEffects";
      case "unsupported field entity_scores": return "predicateScores";
      default: return "predicate";
    }
  }))];
  const definition = readAdvancementDefinition(raw, ctx.mappings, ctx.sourceVersion ?? ctx.parser.options.version);
  if (!definition) return ["definitionInvalid"];
  return Object.values(definition.triggers ?? {}).some(t => "reason" in t) ? ["advancement"] : [];
}
