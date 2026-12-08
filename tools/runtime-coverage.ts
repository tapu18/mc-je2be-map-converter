// Capability inspection only: never execute corpus commands or publish runtime diagnostics.
import {
  chainHostProfile, runtimeCommandRejection, executeLevelRejection, functionHostProfile, profileHost, readsWorldStep,
  entityNbtRejection, entityTarget, functionEntityArgumentRejection, evaluatesInRuntime, itemCommandRejection,
  lecternPlacement, lecternJavaVersion, normalizeCommandIR, prepareClickText,
  prepareSignPlacement, rewriteNativeCommand, setIrTextFormat, toCommandIR,
  readPredicate, predicateProblems, readAdvancementDefinition, bedrockEntityType, UNSUMMONABLE, eventCriterion,
  type CommandIR, type ExecutionHost, type HostProfile, type LineRejection, type RewriteContext,
} from "@je2be/core";

// Checked against OPEN issues and their milestones on 2026-12-08 (#680). Do not use compatibility.jsonl's
// historical owners (some are closed). Unmapped failures explicitly request a new issue. A string owner
// marks a reason that is not unsupported work (no issue can own it).
export const runtimeReasons = {
  grammar: ["文法なし・版の候補で不一致", 0, 0],
  syntax: ["構文不受理", 0, 0], normalization: ["旧版の意味の正規化が未対応", 0, 0],
  macro: ["マクロの具体値がなく判定できない", 0, "判定対象外（静的に具体値なし。実行時に具体化した行で判定）"],
  selectorOther: ["中核セレクタの回転・level・type タグ", 2, 581],
  selector: ["その他の中核セレクタ", 0, 0],
  entityNbt: ["エンティティ NBT の未対応の投影・操作", 2, 492],
  blockArguments: ["function with block のホスト読み出しなし", 0, 0],
  execute: ["execute の中核・ホストが未対応", 2, 179],
  blockRead: ["ワールドの読み取り条件（ブロックタグ・positioned over 等）が未対応", 2, 683],
  blockNbt: ["ブロック命令・ID・状態・NBT が未対応", 2, 607],
  item: ["アイテム操作・条件・コンポーネントが未対応", 2, 180],
  click: ["クリックの変換が未対応", 2, 178],
  sound: ["サウンドの委譲が未対応", 2, 189], particle: ["粒子の委譲が未対応", 2, 188],
  summon: ["summon の状態・NBT の委譲が未対応", 2, 182],
  summonTags: ["summon の Tags・Rotation が未対応", 2, 182],
  summonDisplay: ["summon の表示エンティティの NBT が未対応", 2, 659],
  summonMarker: ["summon の marker が未対応", 2, 182],
  summonInteraction: ["summon の interaction が未対応", 2, 182],
  summonType: ["summon のエンティティ種別が未対応", 2, 182],
  scoreDisplay: ["scoreboard の表示名の書式が未対応", 2, 787],
  scoreObjective: ["scoreboard の統計等の基準・numberformat が未対応", 2, 810],
  scoreWildcard: ["scoreboard の * ワイルドカードが未対応", 2, 786],
  score: ["scoreboard の未対応の形（要 Issue 化）", 0, 0],
  native: ["中核の受け手・BE 委譲がない命令", 2, 179],
  predicate: ["predicate の条件が未対応", 2, 582],
  predicateEquipment: ["predicate の equipment が未対応", 2, 582],
  predicateEffects: ["predicate の effects が未対応", 2, 582],
  predicateScores: ["predicate の entity_scores が未対応", 2, 582],
  advancement: ["進捗の自動達成条件が未対応", 2, 176],
  definitionInvalid: ["定義の形式・JSON が不正", 0, 0],
} as const satisfies Record<string, readonly [string, 0 | 1 | 2, number | string]>;
export type RuntimeReason = keyof typeof runtimeReasons;
export type RuntimeVerdict = {handled: true; route: "core" | "host"} | {handled: false; reason: RuntimeReason};
const fail = (reason: RuntimeReason): RuntimeVerdict => ({handled: false, reason});
/** The bundled host's profile for a corpus row: function lines and command-block lines run with different capabilities (#624). */
export const coverageProfile = (source: "fn" | "cb"): HostProfile => source === "cb" ? chainHostProfile : functionHostProfile;
function selectorReason(ir: CommandIR, terminal: boolean): RuntimeReason | undefined {
  const nodes = [...ir.context.flatMap(step => step.nodes), ...(terminal ? ir.command?.nodes ?? [] : [])];
  for (const {value} of nodes) {
    if (value?.kind !== "selector" || entityTarget(value)) continue;
    if (value.selector.arguments.some(a => ["x_rotation", "y_rotation", "level"].includes(a.key) || a.key === "type" && a.value.kind === "resource" && a.value.tag)) return "selectorOther";
    return "selector";
  }
}
export function runtimeCommandCoverage(source: string, ctx?: RewriteContext, profile: HostProfile = functionHostProfile): RuntimeVerdict {
  if (source.trim().startsWith("$")) return fail("macro");
  if (!ctx) return fail("grammar");
  const parsed = ctx.parser.parse(source.trim());
  if (!parsed.ok) return fail("syntax");
  // Use the same trimmed source as the parser for node offsets.
  const normalized = normalizeCommandIR(toCommandIR(source.trim(), parsed.nodes), ctx.sourceVersion ?? ctx.parser.options.version ?? "26.3");
  if (!normalized.ok) return fail("normalization");
  setIrTextFormat(normalized.ir, ctx.parser.options.textFormat);
  return assess(normalized.ir, ctx, profileHost(profile));
}
const levelReasons: Record<Exclude<LineRejection["kind"], "executeStep">, RuntimeReason> = {
  executeTarget: "execute", selectorNbt: "entityNbt", entityCondition: "entityNbt", entityStore: "entityNbt", entityNbt: "entityNbt", itemCondition: "item",
  runtimeCommand: "native", // Terminal only; executeLevelRejection never returns it.
};
function assess(ir: CommandIR, ctx: RewriteContext, host: ExecutionHost): RuntimeVerdict {
  // The runtime's own judgement for this execute level, shared with the converter's diagnostics.
  const rejection = executeLevelRejection(ir, host, {mappings: ctx.mappings, textFormat: ctx.parser.options.textFormat});
  if (rejection && rejection.kind !== "executeStep") return fail(levelReasons[rejection.kind]);
  const selection = selectorReason(ir, false);
  if (selection) return fail(selection);
  for (const step of ir.context) {
    if ((step.kind === "if" || step.kind === "unless") && step.nodes[0]?.name === "block") {
      const predicate = step.nodes[2]?.value;
      if (predicate?.kind === "block" && (predicate.tag || !ctx.mappings.blockProperties(predicate.id))) return fail("blockRead");
    }
  }
  if (rejection) {
    // execute if/unless data block reads block NBT, which the block-NBT work owns (#607).
    if (rejection.step?.nodes[0]?.name === "data") return fail("blockNbt");
    return fail(rejection.step && readsWorldStep(rejection.step) ? "blockRead" : "execute");
  }
  if (ir.command?.run) return assess(ir.command.run, ctx, host);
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
    if (functionEntityArgumentRejection(ir)) return fail("entityNbt");
    if (ir.command.nodes[2]?.name === "block") return fail("blockArguments");
  }
  if (core || !ir.command) return {handled: true, route: "core"};
  // The runtime fails its own commands' unsupported forms instead of delegating them (#771).
  const native = runtimeCommandRejection(ir) ? undefined : rewriteNativeCommand(ir.source, ctx);
  if (native?.status === "unchanged" || native?.status === "rewritten") return {handled: true, route: "host"};
  switch (ir.command.name) {
    case "playsound": case "stopsound": return fail("sound");
    case "particle": return fail("particle");
    case "summon": {
      const entity = ir.command.nodes[0]?.value;
      if (entity?.kind === "resource") {
        if (entity.id === "minecraft:marker") return fail("summonMarker");
        if (entity.id === "minecraft:interaction") return fail("summonInteraction");
        if (["minecraft:text_display", "minecraft:item_display", "minecraft:block_display"].includes(entity.id)) return fail("summonDisplay");
        // A type BE cannot summon fails whatever its NBT is (#680).
        if (UNSUMMONABLE.has(entity.id) || !bedrockEntityType(entity.id)) return fail("summonType");
      }
      const nbt = ir.command.nodes.find(n => n.value?.kind === "nbt")?.value;
      if (nbt?.kind === "nbt" && nbt.value.type === "compound" && nbt.value.value.size) {
        return fail([...nbt.value.value.keys()].every(k => ["Tags", "Rotation"].includes(k)) ? "summonTags" : "summon");
      }
      return fail("summonType");
    }
    case "scoreboard": return fail(scoreReason(ir.command.nodes));
    case "setblock": case "fill": case "data": return fail("blockNbt");
    default: return fail("native");
  }
}
function scoreReason(nodes: NonNullable<CommandIR["command"]>["nodes"]): RuntimeReason {
  const [group, op] = [nodes[0]?.name, nodes[1]?.name];
  const word = (name: string) => {
    const value = nodes.find(n => n.kind === "argument" && n.name === name)?.value;
    return value && (value.kind === "name" || value.kind === "word" || value.kind === "string") ? value.value : undefined;
  };
  if (group === "objectives") {
    // Criteria other than dummy/trigger/events and numberformat have no runtime form (#810).
    if (op === "add" && word("criteria") !== "dummy" && word("criteria") !== "trigger" && eventCriterion(word("criteria")) === undefined) return "scoreObjective";
    if (op === "modify" && nodes.some(n => n.name === "numberformat")) return "scoreObjective";
    return "scoreDisplay";
  }
  if (op === "display") return "scoreDisplay";
  if (["targets", "target", "source"].some(name => word(name) === "*")) return "scoreWildcard";
  return "score";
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
