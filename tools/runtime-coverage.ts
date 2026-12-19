// Capability inspection only: never execute corpus commands or publish runtime diagnostics.
import {
  chainHostProfile, clickRelationRejection, executorKinds, runtimeCommandRejection, executeLevelRejection, functionHostProfile, profileHost, readsWorldStep,
  entityNbtRejection, entityTarget, functionEntityArgumentRejection, evaluatesInRuntime, itemCommandRejection, prepareItemBlocks,
  lecternPlacement, lecternJavaVersion, normalizeCommandIR, prepareClickText,
  prepareBlockPlacement, blockItemValueRejection, blockNbtForm, functionBlockArgumentRejection, rewriteNativeCommand, setIrTextFormat, toCommandIR,
  placeTemplate, readPredicate, predicateProblems, readAdvancementDefinition, bedrockEntityType, UNSUMMONABLE, isSupportedCriterion,
  type CommandIR, type ExecuteStep, type ExecutionHost, type HostProfile, type LineRejection, type ParsedNode, type RewriteContext,
} from "@je2be/core";

/** When the owner table was last checked against OPEN issues and their milestones (#900). */
export const ownersCheckedOn = "2026-12-19";
// Do not use compatibility.jsonl's historical owners (some are closed). Unmapped failures explicitly request a new issue. A string owner
// marks a reason that is not unsupported work (no issue can own it).
export const runtimeReasons = {
  grammar: ["文法なし・版の候補で不一致", 0, 0],
  syntax: ["構文不受理", 0, 0], normalization: ["旧版の意味の正規化が未対応", 0, 0],
  macro: ["マクロの具体値がなく判定できない", 0, "判定対象外（静的に具体値なし。実行時に具体化した行で判定）"],
  selector: ["その他の中核セレクタ", 0, 0],
  entityNbt: ["エンティティ NBT の未対応の投影・操作", 2, 492],
  displayNbt: ["表示エンティティの NBT の値（行列の分解・文字の成分など）が未対応", 2, 659],
  blockArguments: ["function with block の NBT 全体の読み出しが未対応", 2, 607],
  execute: ["execute の中核・ホストが未対応", 2, 179],
  executeSummon: ["execute summon が未対応", 1, 963],
  executeBossbar: ["execute store … bossbar が未対応", 1, 949],
  dimension: ["BE にないディメンション（execute in）が未対応", 2, 718],
  blockRead: ["ワールドの読み取り条件（ブロックタグ・positioned over 等）が未対応", 2, 683],
  blockNbt: ["ブロック命令・ID・状態・NBT が未対応", 2, 607],
  containerNbt: ["容器の NBT（data block・execute・setblock の Items）の一部が未対応", 1, 1059],
  item: ["アイテム操作・条件・コンポーネントが未対応", 2, 180],
  click: ["クリックの変換が未対応", 2, 178],
  sound: ["サウンドの委譲が未対応", 2, 189], particle: ["粒子の委譲が未対応", 2, 188],
  summon: ["summon の状態・NBT の委譲が未対応", 2, 182],
  summonTags: ["summon の Tags・Rotation が未対応", 2, 182],
  summonDisplay: ["summon の表示エンティティの NBT が未対応", 2, 659],
  summonMarker: ["summon の marker が未対応", 2, 182],
  summonInteraction: ["summon の interaction が未対応", 2, 182],
  summonType: ["summon のエンティティ種別が未対応", 1, 964],
  summonMannequin: ["summon の mannequin が未対応", 1, 1053],
  scoreDisplay: ["scoreboard の表示名の書式が未対応", 2, 787],
  scoreObjective: ["scoreboard の統計等の基準・numberformat が未対応", 2, 810],
  scoreWildcard: ["scoreboard の * ワイルドカードが未対応", 1, 1060],
  score: ["scoreboard の未対応の形（要 Issue 化）", 0, 0],
  native: ["中核の受け手・BE 委譲がない命令（下の個別の命令を除く）", 2, 179],
  nativeRandom: ["random が未対応", 1, 947],
  nativeTeam: ["team= で絞る tp・tag・tellraw が未対応", 2, 758],
  nativeNoForm: ["BE に表す手段がない tp・tag・tellraw（額縁・keybind など）", 0, "BE に受け皿なし。変換レポートが行ごとに理由を示す"],
  nativeBossbar: ["bossbar が未対応", 1, 949],
  nativeAttribute: ["attribute が未対応", 1, 961],
  nativeDamage: ["damage が未対応", 1, 962],
  blockVolume: ["fill・clone の範囲が BE の上限（32,768 ブロック）を超える", 1, 1016],
  templateResource: ["place template の参照構造物を確認できない", 0, "構造物ファイルを含むワールドで判定"],
  templateArguments: ["place template の引数に未対応", 0, 0],
  predicate: ["predicate の条件が未対応", 2, 1021],
  predicateEquipment: ["predicate の equipment の一部が未対応", 2, 1021],
  predicateEffects: ["predicate の effects の一部が未対応", 2, 1021],
  predicateScores: ["predicate の entity_scores の一部が未対応", 2, 1021],
  advancement: ["進捗の自動達成条件が未対応", 2, 176],
  definitionInvalid: ["定義の形式・JSON が不正", 0, 0],
} as const satisfies Record<string, readonly [string, 0 | 1 | 2, number | string]>;
export type RuntimeReason = keyof typeof runtimeReasons;
/** Whether an open stage 1 issue owns this unsupported reason (#900). */
export const isStage1 = (reason: RuntimeReason): boolean => runtimeReasons[reason][1] === 1;
export type RuntimeVerdict = {handled: true; route: "core" | "host"} | {handled: false; reason: RuntimeReason};
/**
 * Where a row failed, in public grammar vocabulary only (#611): literals, argument parser types and selector
 * variables. Never argument values, names, NBT or diagnostics.
 */
export type RuntimeFailureShape = {
  /** The runtime's rejection kind (fixed vocabulary), when the runtime's own line check rejected the row. */
  rejection?: LineRejection["kind"];
  /** The execute step or command at fault. */
  at?: string;
  /** Each execute modifier's head (`if score`, `store result score`), in written order. */
  modifiers: string[];
  /** The terminal command's head (`scoreboard players set`). */
  command?: string;
};
type Assessed = RuntimeVerdict & {rejection?: LineRejection["kind"]; at?: string};
const fail = (reason: RuntimeReason, at?: string, rejection?: LineRejection["kind"]): Assessed =>
  ({handled: false, reason, ...(at === undefined ? {} : {at}), ...(rejection ? {rejection} : {})});
const SELECTOR_VARIABLES = new Set(["p", "a", "r", "s", "e", "n"]);
const nodeForm = (node: ParsedNode): string => node.kind === "literal" ? node.name
  : node.value?.kind === "selector" ? (SELECTOR_VARIABLES.has(node.value.selector.variable) ? `@${node.value.selector.variable}` : "<selector>")
  : `<${node.parser ?? "argument"}>`;
const head = (first: string, nodes: ParsedNode[]): string => {
  const words = [first];
  for (const node of nodes) { if (node.kind !== "literal") break; words.push(node.name); }
  return words.join(" ");
};
/** A step's full form, e.g. `if score @s <minecraft:objective> matches <minecraft:int_range>`. */
export const stepForm = (step: ExecuteStep): string => [step.kind, ...step.nodes.map(nodeForm)].join(" ");
const commandForm = (command: NonNullable<CommandIR["command"]>): string => [command.name, ...command.nodes.map(nodeForm)].join(" ");
function irShape(ir: CommandIR, into: RuntimeFailureShape): RuntimeFailureShape {
  for (const step of ir.context) into.modifiers.push(head(step.kind, step.nodes));
  if (ir.command?.run) return irShape(ir.command.run, into);
  if (ir.command) into.command = head(ir.command.name, ir.command.nodes);
  return into;
}
/** The bundled host's profile for a corpus row: function lines and command-block lines run with different capabilities (#624). */
export const coverageProfile = (source: "fn" | "cb"): HostProfile => source === "cb" ? chainHostProfile : functionHostProfile;
function selectorReason(ir: CommandIR, terminal: boolean): {reason: RuntimeReason; at: string} | undefined {
  const sites = [...ir.context.map(step => ({nodes: step.nodes, at: () => stepForm(step)})),
    ...(terminal && ir.command ? [{nodes: ir.command.nodes, at: () => commandForm(ir.command!)}] : [])];
  for (const site of sites) for (const {value} of site.nodes) {
    if (value?.kind !== "selector" || entityTarget(value)) continue;
    return {reason: "selector", at: site.at()};
  }
}
export function runtimeCommandCoverage(source: string, ctx?: RewriteContext, profile: HostProfile = functionHostProfile): RuntimeVerdict {
  const {verdict} = runtimeCommandBreakdown(source, ctx, profile);
  return verdict;
}
/** {@link runtimeCommandCoverage} with the failing shape for `coverage:corpus --breakdown` (#611). */
export function runtimeCommandBreakdown(source: string, ctx?: RewriteContext, profile: HostProfile = functionHostProfile):
    {verdict: RuntimeVerdict; shape?: RuntimeFailureShape} {
  const text = source.trim();
  if (text.startsWith("$")) return {verdict: fail("macro")};
  if (!ctx) return {verdict: fail("grammar")};
  const parsed = ctx.parser.parse(text);
  if (!parsed.ok) return {verdict: fail("syntax")};
  // Use the same trimmed source as the parser for node offsets.
  const ir = toCommandIR(text, parsed.nodes);
  const normalized = normalizeCommandIR(ir, ctx.sourceVersion ?? ctx.parser.options.version ?? "26.3");
  if (!normalized.ok) return {verdict: fail("normalization"), shape: irShape(ir, {modifiers: []})};
  setIrTextFormat(normalized.ir, ctx.parser.options.textFormat);
  // A command block has no executor; the callers of a function line are unknown here (#1064).
  const relation = clickRelationRejection(normalized.ir, profile === chainHostProfile ? executorKinds.none : executorKinds.unknown);
  const assessed = relation ? fail(levelReason(relation), undefined, relation.kind) : assess(normalized.ir, ctx, profileHost(profile));
  if (assessed.handled) return {verdict: {handled: true, route: assessed.route}};
  const shape = irShape(normalized.ir, {modifiers: []});
  if (assessed.rejection) shape.rejection = assessed.rejection;
  if (assessed.at !== undefined) shape.at = assessed.at;
  return {verdict: {handled: false, reason: assessed.reason}, shape};
}
/** Container items belong to #1059; other block entity keys stay with the block-NBT work (#607). */
const blockNbtReason = (error: string): RuntimeReason => /block key|must start with Items|whole block NBT/.test(error) ? "blockNbt" : "containerNbt";
/**
 * Values no display can hold are named by their field and stay with #659. The rest of entity NBT, including fields with no Bedrock state, is #492's.
 */
const entityNbtReason = (error: string): RuntimeReason => /^unsupported entity NBT: (?:text|transformation)[.:]/.test(error) ? "displayNbt" : "entityNbt";
const levelReasons: Record<Exclude<LineRejection["kind"], "executeStep" | "blockNbt" | "selectorNbt" | "entityCondition" | "entityStore" | "entityNbt">, RuntimeReason> = {
  executeTarget: "execute", executeAttacker: "execute", dimension: "dimension", itemCondition: "item",
  selectorArgument: "selector", blockTag: "blockRead",
  runtimeCommand: "native", // Terminal only; executeLevelRejection never returns it.
};
/** Commands without a receiver that stage 1 issues own (#900). The other ones stay with #179. */
const nativeReasons: Readonly<Record<string, RuntimeReason>> = {
  random: "nativeRandom", bossbar: "nativeBossbar", attribute: "nativeAttribute", damage: "nativeDamage",
};
/** `tp`, `tag` and `tellraw` run natively or through the runtime's selection (#948); these lines have neither. */
const entityCommandReason = ({nodes}: NonNullable<CommandIR["command"]>): RuntimeReason =>
  nodes.some(({value}) => value?.kind === "selector" && value.selector.arguments.some(({key}) => key === "team")) ? "nativeTeam" : "nativeNoForm";
/** The execute steps the bundled host cannot compile. */
function stepReason(step: ExecuteStep | undefined): RuntimeReason {
  if (!step) return "execute";
  if (readsWorldStep(step)) return "blockRead";
  if (step.kind === "summon") return "executeSummon";
  return step.kind === "store" && step.nodes[1]?.name === "bossbar" ? "executeBossbar" : "execute";
}
const BEDROCK_VOLUME = 32768;
/** Whether the written corners alone show that a `fill` or `clone` exceeds Bedrock's limit; BE then changes nothing (#1016). */
function exceedsVolume({name, nodes}: NonNullable<CommandIR["command"]>): boolean {
  if (name !== "fill" && name !== "clone") return false;
  const [from, to] = nodes.filter(n => n.parser === "minecraft:block_pos").map(n => n.value);
  if (from?.kind !== "coordinates" || to?.kind !== "coordinates") return false;
  let volume = 1;
  for (const [axis, start] of from.coordinates.entries()) {
    const end = to.coordinates[axis];
    // A mix of absolute and relative corners, or local ones, has a size only at run time.
    if (!end || start.kind !== end.kind || start.kind === "local") return false;
    volume *= Math.abs(end.value - start.value) + 1;
  }
  return volume > BEDROCK_VOLUME;
}
function levelReason({kind, error}: LineRejection): RuntimeReason {
  switch (kind) {
    case "executeStep": return "execute";
    case "blockNbt": return blockNbtReason(error);
    case "selectorNbt": case "entityCondition": case "entityStore": case "entityNbt": return entityNbtReason(error);
    default: return levelReasons[kind];
  }
}
function assess(ir: CommandIR, ctx: RewriteContext, host: ExecutionHost): Assessed {
  // The runtime's own judgement for this execute level, shared with the converter's diagnostics.
  const rejection = executeLevelRejection(ir, host, {mappings: ctx.mappings, textFormat: ctx.parser.options.textFormat});
  const terminal = ir.command ? commandForm(ir.command) : undefined;
  if (rejection && rejection.kind !== "executeStep") return fail(levelReason(rejection), rejection.step ? stepForm(rejection.step) : undefined, rejection.kind);
  const selection = selectorReason(ir, false);
  if (selection) return fail(selection.reason, selection.at);
  for (const step of ir.context) {
    if ((step.kind === "if" || step.kind === "unless") && step.nodes[0]?.name === "block") {
      const predicate = step.nodes[2]?.value;
      if (predicate?.kind === "block" && (predicate.tag || !ctx.mappings.blockProperties(predicate.id))) return fail("blockRead", stepForm(step));
    }
  }
  if (rejection) {
    const at = rejection.step ? stepForm(rejection.step) : undefined;
    return fail(stepReason(rejection.step), at, rejection.kind);
  }
  if (ir.command?.run) return assess(ir.command.run, ctx, host);
  if (prepareClickText(ir, ctx).length) return fail("click", terminal);
  const sign = prepareBlockPlacement(ir, ctx);
  if (sign && "reason" in sign) return fail(sign.kind === "container" ? blockNbtReason(String(sign.reason)) : "blockNbt", terminal);
  const blockItems = blockItemValueRejection(ir, ctx.mappings);
  if (blockItems) return fail("containerNbt", terminal);
  const lectern = lecternPlacement(ir.command);
  if (lectern && ("reason" in lectern || (ctx.sourceVersion ?? ctx.parser.options.version) !== lecternJavaVersion)) return fail("blockNbt", terminal);
  // The bundled host has placeSign/placeLectern but no writeBlock. Ordinary setblock must
  // pass the native rewriter even though evaluatesInRuntime also supports a writeBlock host.
  const core = !!sign && "placement" in sign || !!lectern && !("reason" in lectern)
    || ir.command?.name !== "setblock" && evaluatesInRuntime(ir);
  if (core || ["data", "scoreboard", "advancement", "function", "schedule", "trigger"].includes(ir.command?.name ?? "")) {
    const selection = selectorReason(ir, true);
    if (selection) return fail(selection.reason, selection.at);
  }
  const entityNbt = entityNbtRejection(ir);
  if (entityNbt) return fail(entityNbtReason(entityNbt), terminal);
  prepareItemBlocks(ir, ctx.mappings);
  if (itemCommandRejection(ir, ctx.mappings)) return fail("item", terminal);
  if (ir.command?.name === "function" && ir.command.nodes[1]?.name === "with") {
    if (functionEntityArgumentRejection(ir)) return fail("entityNbt", terminal);
    const args = functionBlockArgumentRejection(ir.command);
    if (args) return fail(blockNbtReason(args), terminal);
    if (ir.command.nodes[2]?.name === "block" && !ir.command.nodes[4]) return fail("blockArguments", terminal);
  }
  if (ir.command && exceedsVolume(ir.command)) return fail("blockVolume", terminal);
  if (core || !ir.command) return {handled: true, route: "core"};
  const block = blockNbtForm(ir);
  if (block?.status === "unsupported") return fail(blockNbtReason(block.reason), terminal);
  // The runtime fails its own commands' unsupported forms instead of delegating them (#771).
  const native = runtimeCommandRejection(ir) ? undefined : rewriteNativeCommand(ir.source, ctx);
  if (native?.status === "unchanged" || native?.status === "rewritten") return {handled: true, route: "host"};
  switch (ir.command.name) {
    case "place":
      if (ir.command.nodes[0]?.name !== "template") return fail("native", terminal);
      return fail("reason" in placeTemplate(ir.command.nodes, ir.source) ? "templateArguments" : "templateResource", terminal);
    case "playsound": case "stopsound": return fail("sound", terminal);
    case "particle": return fail("particle", terminal);
    case "summon": {
      const entity = ir.command.nodes[0]?.value;
      if (entity?.kind === "resource") {
        if (entity.id === "minecraft:marker") return fail("summonMarker", terminal);
        if (entity.id === "minecraft:interaction") return fail("summonInteraction", terminal);
        if (["minecraft:text_display", "minecraft:item_display", "minecraft:block_display"].includes(entity.id)) return fail("summonDisplay", terminal);
        if (entity.id === "minecraft:mannequin") return fail("summonMannequin", terminal);
        // A type BE cannot summon fails whatever its NBT is (#680).
        if (UNSUMMONABLE.has(entity.id) || !bedrockEntityType(entity.id)) return fail("summonType", terminal);
      }
      const nbt = ir.command.nodes.find(n => n.value?.kind === "nbt")?.value;
      if (nbt?.kind === "nbt" && nbt.value.type === "compound" && nbt.value.value.size) {
        return fail([...nbt.value.value.keys()].every(k => ["Tags", "Rotation"].includes(k)) ? "summonTags" : "summon", terminal);
      }
      return fail("summonType", terminal);
    }
    case "scoreboard": return fail(scoreReason(ir.command.nodes), terminal);
    case "setblock": case "fill": case "data": return fail("blockNbt", terminal);
    case "tp": case "teleport": case "tag": case "tellraw": return fail(entityCommandReason(ir.command), terminal);
    default: return fail(nativeReasons[ir.command.name] ?? "native", terminal);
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
    if (op === "add" && !isSupportedCriterion(word("criteria"))) return "scoreObjective";
    if (op === "modify" && nodes.some(n => n.name === "numberformat")) return "scoreObjective";
    return "scoreDisplay";
  }
  if (op === "display") return "scoreDisplay";
  if (["targets", "target", "source"].some(name => word(name) === "*")) return "scoreWildcard";
  return "score";
}
export function runtimeDefinitionCoverage(kind: "predicate" | "advancement", raw: unknown, ctx: RewriteContext): RuntimeReason[] {
  if (kind === "predicate") return [...new Set(predicateProblems(readPredicate(raw, ctx.mappings, ctx.sourceVersion ?? ctx.parser.options.version)).map((problem): RuntimeReason => {
    if (problem.startsWith("equipment: ")) return "predicateEquipment";
    if (problem.startsWith("effects: ")) return "predicateEffects";
    if (problem.startsWith("entity_scores: ")) return "predicateScores";
    return "predicate";
  }))];
  const definition = readAdvancementDefinition(raw, ctx.mappings, ctx.sourceVersion ?? ctx.parser.options.version);
  if (!definition) return ["definitionInvalid"];
  return Object.values(definition.triggers ?? {}).some(t => "reason" in t) ? ["advancement"] : [];
}
