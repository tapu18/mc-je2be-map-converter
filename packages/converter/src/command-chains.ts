import type { LecternStructures } from "./lectern-structures.ts";
import {
  chainHostProfile, profileHost, nbtTextRuntime, executeDimensionRejection, clickRelationError, executorAfter, executorKinds, followExecutor, predicateReferences, nativeBlockConditionSource, commandBlockBehind, commandBlockLinks, compileModifier, countsFilledBlocks, irGrammarVersion, lecternJavaVersion, lecternPlacement, entityConditionRejection, entityNbtNeedsWritablePhase, blockItemValueRejection, blockNbtNeedsWritablePhase, blockStepRejection, isBlockDataStep, itemCommandRejection, lootCommandRejection, itemConditionRejection, setIrTextFormat, itemRuntime, entityNbtRejection, entitySelectorNbtRejection, entityStorePathRejection, normalizeCommandIR, gameRuleSettingResult, isGameRuleQuery, prepareBlockPredicates, prepareClickText, prepareItemBlocks, prepareBlockPlacement, readAdvancementCommand, rewriteCommand, rewriteNativeCommand, runtimeCommandRejection, runtimeFamilies, serializeCommandIR, toCommandIR,
  type CommandBlockInfo, type CommandIR, type ExecutorKinds, type RewriteContext, type RuntimeChain, type RuntimeState, type TextFormat,
} from "@je2be/core";

type Site = Pick<CommandBlockInfo, "dimension" | "pos">;
type NonemptyChain = [CommandBlockInfo, ...CommandBlockInfo[]];

export type ChainDecision = {
  head: Site;
  blocks: CommandBlockInfo["pos"][];
  status: "native" | "runtime" | "unsupported";
  reason: string;
  at?: Site;
  launcherId?: string;
  /** The runtime chain runs whole after the tick's command blocks (#236, #370). */
  deferred?: true;
  /** Blocks of a runtime chain that neither the runtime nor BE can run. They fail, and the rest of the chain runs (#747). */
  skipped?: SkippedBlock[];
  /** Blocks that run, but fail for an executor the converter could not rule out (`execute on target|attacker`, #1064). */
  unresolved?: SkippedBlock[];
};
export type SkippedBlock = { at: Site; reason: string };

type ChainGroup = { blocks: NonemptyChain; reason?: string };

/** Include orphan components so a loop or a join from an orphan cannot be missed. */
export function groupCommandChains(blocks: readonly CommandBlockInfo[]): ChainGroup[] {
  const links = commandBlockLinks(blocks);
  const incoming = new Map<CommandBlockInfo, CommandBlockInfo[]>();
  for (const [from, to] of links) {
    const sources = incoming.get(to);
    if (sources) sources.push(from);
    else incoming.set(to, [from]);
  }

  const visited = new Set<CommandBlockInfo>();
  const groups: ChainGroup[] = [];
  for (const block of blocks) {
    if (visited.has(block)) continue;
    const component: NonemptyChain = [block];
    visited.add(block);
    for (const current of component) {
      const neighbors = [...(incoming.get(current) ?? []), links.get(current)];
      for (const neighbor of neighbors) {
        if (!neighbor || visited.has(neighbor)) continue;
        visited.add(neighbor);
        component.push(neighbor);
      }
    }
    const root = component.find(candidate => candidate.kind !== "chain");
    const join = component.some(candidate => (incoming.get(candidate)?.length ?? 0) > 1);
    const noSource = component.every(candidate => incoming.has(candidate));
    // With at most one outgoing edge, a join can also lead into a cycle.
    const first = root ?? block;
    const path = new Set([first]);
    const ordered: NonemptyChain = [first];
    let cursor = links.get(first);
    while (cursor && !path.has(cursor)) {
      path.add(cursor);
      ordered.push(cursor);
      cursor = links.get(cursor);
    }
    const reasons = [
      ...(join ? ["合流"] : []),
      ...(cursor || noSource ? ["ループ"] : []),
      ...(!root && !cursor && !noSource ? ["起動できる先頭がない"] : []),
      ...(component.some(candidate => !candidate.kind || !candidate.facing) ? ["種類または向きが不明"] : []),
    ];
    groups.push(reasons.length
      ? { blocks: [first, ...component.filter(candidate => candidate !== first)], reason: `チェーンの構成が未対応: ${reasons.join("、")}` }
      : { blocks: ordered });
  }
  return groups;
}

/**
 * #93 decision 2 (2026-11-28): a chain whose later step consumes a delegated command's success runs whole after the
 * tick's command blocks, where the delegation reports BE's `successCount` synchronously.
 */
export const deferredSuccess = "BE に任せた命令の成否を後ろの命令が使うため、チェーン全体をその tick のコマンドブロックの後に実行する（#93 の判断2）";
/** A chain pulled along with a chain deferred for a delegated command's success (#93 decision 2). */
export const sharedStatePrefix = "後に回したチェーンと同じ状態を読み書きするため、まとめてその tick のコマンドブロックの後に実行する";
export const sharedStateReason = (head: Site, state: string): string =>
  `${sharedStatePrefix}（${head.dimension} ${head.pos.join(" ")} のチェーンと ${state}）`;
/** BE reports only `successCount`, not Java's result value. */
export const delegatedResult = "BE に任せた命令の結果の値（execute store result など）を後ろの命令が使う。BE では成否の数しか得られない";
/** How a later step uses an outcome. `result` needs the value; `success` only whether it succeeded. */
type Consumer = false | "success" | "result";
/**
 * In the launcher callback, delegated commands run at the next writable phase, so a later runtime read would see the
 * world before them (#364). A chain whose runtime reads entities after a delegation moves whole to the writable phase,
 * where delegations run synchronously (#370, #400). Other block reads remain unsupported.
 */
export const readAfterDelegation = "委譲したブロックの書き込みの後に、未対応のブロック読み取りがある";
export const deferredReads = "ワールドの読み取りに書き込み可能な段階が必要なため、チェーン全体をその tick のコマンドブロックの後に実行する";
export const deferredReward = "進捗の報酬関数に BE へ委譲する命令があるため、チェーン全体をその tick のコマンドブロックの後に実行する";
export const deferredMacro = "呼び出す関数のマクロ命令を実行時に BE へ委譲するため、チェーン全体をその tick のコマンドブロックの後に実行する";
export const deferredNbt = "看板・容器の配置、NBT の更新・文字への展開またはアイテムの操作に書き込み可能なフェーズが必要なため、チェーン全体をその tick のコマンドブロックの後に実行する";

type Nodes = CommandIR["context"][number]["nodes"];
type Writes = { entities: boolean; blocks: boolean };
/** Delegated commands that change neither entities nor blocks. */
const inert = new Set(["say", "tellraw", "title", "tell", "msg", "w", "me", "playsound", "stopsound", "particle", "gamerule", "difficulty", "time", "weather", "bossbar"]);
/** What a delegated command may change. Unknown commands may change both. `destroy` drops item entities. */
function writes(command: CommandIR["command"]): Writes {
  if (command && inert.has(command.name)) return { entities: false, blocks: false };
  if (command && ["setblock", "fill", "clone"].includes(command.name) && !command.nodes.some(node => node.kind === "literal" && node.name === "destroy")) {
    return { entities: false, blocks: true };
  }
  return { entities: true, blocks: true };
}
/** Which delegated writes evaluating these nodes observes. Plain score holder names only read runtime scores. */
function readsWorld(nodes: Nodes, blocks: boolean, written: Writes): Writes {
  return {
    entities: written.entities && nodes.some(node => node.value?.kind === "selector" || node.parser === "minecraft:entity" || node.parser === "minecraft:game_profile"),
    blocks: written.blocks && blocks && nodes.some(node => node.parser === "minecraft:block_pos"),
  };
}
/** A step that runs the rest of the line once per selected entity. */
const forks = (step: CommandIR["context"][number]) => (step.kind === "on" && step.nodes[0]?.name === "passengers")
  || (["as", "at", "positioned", "rotated", "facing"].includes(step.kind)
    && step.nodes.some(node => node.value?.kind === "selector" && node.value.selector.variable !== "s"));
// The bundled host's capabilities while a chain runs, shared with data pack diagnostics and coverage (#624).
const host = profileHost(chainHostProfile);

export function compileRuntimeChain(
  blocks: NonemptyChain,
  ctx: RewriteContext,
  grammarVersion: string,
  textFormat: TextFormat,
  functions: RuntimeState,
  datapackNative: ReadonlyMap<string, string>,
  lecterns?: LecternStructures,
): { chain: RuntimeChain; deferred: false | "reads" | "success" | "nbt" | "reward" | "macro"; skipped: SkippedBlock[]; unresolved: SkippedBlock[] } | { at: Site; reason: string } {
  const delegates = new Map<string, string>();
  // Set once the chain, in execution order, has deferred a BE command it cannot run on the spot.
  const delegated: Writes = { entities: false, blocks: false };
  // Entity reads after writes (#370), or native block predicates (#400), require a writable phase.
  let deferred = false;
  // Set once a delegated command's success is consumed later (#93 decision 2).
  let successDeferred = false;
  let nbtDeferred = false;
  let rewardDeferred = false;
  let rewardDepth = 0;
  let macroDeferred = false;
  // Blocks that fail like a Java command failing at run time (#747). Only a chain with other blocks keeps them.
  const skipped: SkippedBlock[] = [];
  let blockSkip: string | undefined;
  const unresolved: SkippedBlock[] = [];
  let blockUnresolved: string | undefined;
  /**
   * A line that neither the runtime nor BE can run fails like a Java command that fails at run time, as in data pack
   * execution (#353, #679), unless a later step consumes its outcome. A function line is already in the data pack
   * report; a command block is reported as skipped (#747).
   */
  const skip = (reason: string, consumes: Consumer, stack: Set<string>): string | undefined => {
    if (consumes) return reason;
    if (!stack.size) {
      if (blocks.length < 2) return reason;
      blockSkip ??= reason;
    }
    return undefined;
  };
  /** Reads that still lack a writable-phase implementation must reject a preceding block write. */
  const read = (nodes: Nodes, blocks: boolean) => {
    const seen = readsWorld(nodes, blocks, delegated);
    if (seen.blocks) return readAfterDelegation;
    if (seen.entities) deferred = true;
  };
  const record = (command: CommandIR["command"]) => {
    const written = writes(command);
    delegated.entities ||= written.entities;
    delegated.blocks ||= written.blocks;
  };
  const fromDatapack = (source: string) => datapackNative.get(source);
  const fromBlock = (source: string) => {
    const converted = rewriteNativeCommand(source, ctx);
    return converted.status === "unchanged" || converted.status === "rewritten" ? converted.command : undefined;
  };
  const isBlockCondition = (step: CommandIR["context"][number]) =>
    ["block", "blocks"].includes(step.nodes[0]?.name ?? "");
  const readsBlockCondition = (step: CommandIR["context"][number]) =>
    ["if", "unless"].includes(step.kind) && (isBlockCondition(step) || isBlockDataStep(step) || ["loaded", "biome"].includes(step.nodes[0]?.name ?? ""));
  const unsupportedStep = (ir: CommandIR) => ir.context.find(step => !compileModifier(step, host));

  function assess(
    ir: CommandIR,
    consumes: Consumer,
    resolve: (source: string) => string | undefined,
    stack: Set<string>,
    executor: ExecutorKinds,
  ): string | undefined {
    // A store consumes the line's outcome even when the caller does not.
    const own: Consumer = ir.context.some(step => step.kind === "store") ? "result" : consumes;
    if (ir.macro) {
      if (own) return "呼び出し先のマクロ命令の結果を後ろの命令が使い、静的に判定できない";
      // The runtime instantiates the line and delegates its terminal at run time (#452). Its writes are unknown, and
      // the writable phase runs the delegation synchronously.
      deferred = macroDeferred = true;
      delegated.entities = delegated.blocks = true;
      return;
    }
    // Function lines whose executor stays open are in the data pack report.
    const relations = followExecutor(ir, executor).sites;
    const unsupportedRelation = relations.find(site => site.verdict === "unsupported");
    if (relations[0] && !stack.size) blockUnresolved ??= clickRelationError(relations[0].relation);
    const rejection = (unsupportedRelation && clickRelationError(unsupportedRelation.relation)) ?? entitySelectorNbtRejection(ir);
    if (rejection) return skip(rejection, own, stack);
    for (const step of ir.context) {
      const items = (step.kind === "if" || step.kind === "unless") && step.nodes[0]?.name === "items";
      if (items) deferred = nbtDeferred = true;
      const rejection = executeDimensionRejection(step) ?? entityConditionRejection(step) ?? entityStorePathRejection(step) ?? blockStepRejection(step) ?? (items ? itemConditionRejection(step.nodes, ctx.mappings) : undefined);
      if (rejection) return skip(rejection, own, stack);
    }
    for (const step of ir.context.filter(readsBlockCondition)) {
      const predicate = step.nodes[2]?.value;
      if (predicate?.kind === "block" && !predicate.tag && !ctx.mappings?.blockProperties(predicate.id)) {
        return "ブロック条件に対応する Java ブロックが対応表にない";
      }
      if (isBlockCondition(step) && (ir.command || ir.context.at(-1) !== step)) {
        const source = nativeBlockConditionSource(step, ir.source);
        const translated = rewriteCommand(source, ctx);
        if (translated.status === "rewritten" || translated.status === "unchanged") {
          delegates.set(source, `${translated.command} run gamerule commandblockoutput`);
        }
      }
      // Run the read in the writable phase so preceding delegates have taken effect.
      deferred = true;
    }
    const unsupported = unsupportedStep(ir);
    if (unsupported) return skip(`ランタイムで未対応の execute ${unsupported.kind} ${unsupported.nodes[0]?.name ?? ""}`.trimEnd(), own, stack);
    // Predicate resources can hide block/entity reads behind references. Evaluate the whole chain in the writable
    // phase, so native writes earlier in the chain (or an earlier fork) are visible through those resources.
    if (predicateReferences(ir).length) deferred = true;
    const blockItems = blockItemValueRejection(ir, ctx.mappings);
    if (blockItems) return skip(blockItems, own, stack);
    if (entityNbtNeedsWritablePhase(ir) || blockNbtNeedsWritablePhase(ir)) deferred = nbtDeferred = true;
    const before = { ...delegated };
    const reason = assessLine(ir, 0, consumes, resolve, stack, executor);
    if (reason) return reason;
    // The runtime runs the rest of the line per selected entity, so a later fork reads after an earlier fork's delegation.
    const fork = ir.context.findIndex(forks);
    if (fork >= 0 && (before.entities !== delegated.entities || before.blocks !== delegated.blocks)) return assessLine(ir, fork + 1, consumes, resolve, stack, executor);
  }

  function assessLine(
    ir: CommandIR,
    from: number,
    consumes: Consumer,
    resolve: (source: string) => string | undefined,
    stack: Set<string>,
    executor: ExecutorKinds,
  ): string | undefined {
    for (const [index, step] of ir.context.entries()) {
      if (index < from) continue;
      if (step.kind === "store" && ["entity", "block"].includes(step.nodes[1]?.name ?? "")) deferred = nbtDeferred = true;
      if (step.kind === "on" && delegated.entities) deferred = true;
      const reason = read(step.nodes, !readsBlockCondition(step) && (step.kind === "if" || step.kind === "unless"));
      if (reason) return reason;
      if (["if", "unless"].includes(step.kind) && step.nodes[0]?.name === "function") {
        // `if function` passes on a nonzero return value, which a delegation gives exactly when it succeeds.
        const reason = assessFunction(step.nodes[1]?.value, "success", stack, executorAfter(ir.context.slice(0, index), executor));
        if (reason) return reason;
      }
    }
    for (const step of ir.context) {
      if (step.kind === "store") consumes = step.nodes[0]?.name === "success" && consumes !== "result" ? "success" : "result";
    }
    const command = ir.command;
    if (!command) return;
    const inner = executorAfter(ir.context, executor);
    if (command.name === "function") return assessFunction(command.nodes[0]?.value, consumes, stack, inner);
    if (command.name === "return") return command.run && assess(command.run, consumes, resolve, stack, inner);
    const lectern = lecternPlacement(command);
    if (lectern && lecterns) {
      // The runtime has no other way to place the book, and BE rejects the lectern rewrite, so the line fails (#760).
      if ("reason" in lectern) return skip(lectern.reason, consumes, stack);
      const version = resolve === fromBlock ? grammarVersion : irGrammarVersion(ir);
      if (version !== lecternJavaVersion) return skip("本入り書見台の変換は Java 26.3 のコマンドに対応", consumes, stack);
      if (resolve === fromBlock) lecterns.add(lectern.book);
      else if (!lecterns.ids.has(JSON.stringify(lectern.book))) {
        return skip("本入り書見台の構造が対象の Java 文法から生成されていない", consumes, stack);
      }
      deferred = nbtDeferred = true;
      return;
    }
    const block = command.nodes[1]?.value;
    if (command.name === "setblock" && block?.kind === "block" && (block.sign || block.container)) {
      deferred = nbtDeferred = true;
      return;
    }
    const advancement = readAdvancementCommand(ir);
    if (advancement) {
      const reason = read(command.nodes, false);
      if (reason || !advancement.grant) return reason;
      const rewards = new Set(functions.advancements.select(advancement.mode, advancement.id)
        .map(id => functions.advancements.definitions.get(id)?.reward));
      for (const reward of rewards) {
        if (!reward || !functions.functions.has(reward)) continue;
        rewardDepth++;
        const reason = assessFunction({kind: "resource", id: reward, tag: false}, false, stack, executorKinds.player);
        rewardDepth--;
        if (reason) return reason;
      }
      return;
    }
    // Forms, and the rewrite of a text whose values the runtime has read (#840), need the writable phase.
    if (command.name === "tellraw" && command.nodes.some(n => n.value?.kind === "text" && n.value.clicks)
      || nbtTextRuntime.assess({ status: "parsed", ir }).status === "runtime") deferred = nbtDeferred = true;
    const itemRejection = itemCommandRejection(ir, ctx.mappings);
    if (itemRejection) return skip(itemRejection, consumes, stack);
    const lootRejection = lootCommandRejection(ir, functions.lootTables);
    if (lootRejection) return skip(lootRejection, consumes, stack);
    if (command.name === "loot") {
      deferred = nbtDeferred = true;
      if (command.nodes[0]?.name === "spawn") delegated.entities = true;
      return;
    }
    if (itemRuntime.assess({status: "parsed", ir}).status === "runtime") {
      deferred = nbtDeferred = true;
      if (command.name === "give") delegated.entities = true; // An overflow stack can become a dropped item.
      return;
    }
    if (runtimeFamilies.some(family => family.assess({ status: "parsed", ir }).status === "runtime")) {
      // A game rule set earlier in the chain takes effect at the delegation, so read it in the writable phase (#898).
      if (isGameRuleQuery(command)) deferred = true;
      // Script API spawns and kills, and commands delegated per selected entity (#608), need the writable phase.
      if (["summon", "kill", "tag", "effect", "tp", "teleport"].includes(command.name)) deferred = nbtDeferred = true;
      if (entityNbtNeedsWritablePhase({...ir, context: []}) || blockNbtNeedsWritablePhase({...ir, context: []})) {
        // These reads use Script API in the writable phase, after the preceding delegate.
        return;
      }
      return read(command.nodes, true);
    }

    const rejection = entityNbtRejection(ir) ?? runtimeCommandRejection(ir);
    if (rejection) return skip(rejection, consumes, stack);
    const native = resolve(ir.source);
    if (native === undefined) {
      return skip(`ランタイム実行・BE への委譲ともに未対応: ${command.name}`, consumes, stack);
    }
    // The runtime knows the result of a game rule setting once BE accepts it (#898), and counts filtered fills (#1085).
    if (consumes === "result" && gameRuleSettingResult(command) === undefined && !countsFilledBlocks(command)) return delegatedResult;
    // A reward can delegate without making the grant's own result unknown.
    if (rewardDepth) deferred = rewardDeferred = true;
    if (consumes) deferred = successDeferred = true;
    const previous = delegates.get(ir.source);
    if (previous !== undefined && previous !== native) return "同一の命令に複数の BE への委譲先がある";
    delegates.set(ir.source, native);
    record(command);
  }

  function assessFunction(target: CommandIR["context"][number]["nodes"][number]["value"], consumes: Consumer, stack: Set<string>, executor: ExecutorKinds): string | undefined {
    const ids = target?.kind === "resource" ? (target.tag ? functions.functionTags.get(target.id) : [target.id]) : undefined;
    if (!ids) return "呼び出し先の関数・タグが見つからない";
    for (const id of ids) {
      const lines = functions.functions.get(id);
      if (!lines) return `呼び出し先の関数が見つからない: ${id}`;
      if (stack.has(id)) return `再帰する関数の成否は静的に判定できない: ${id}`;
      if (stack.size >= 128) return "関数呼び出しがランタイムの深さ制限を超える";
      stack.add(id);
      for (const line of lines) {
        const reason = assess(line, consumes, fromDatapack, stack, executor);
        if (reason) return reason;
      }
      stack.delete(id);
    }
  }

  for (const [index, block] of blocks.entries()) {
    const previous = blocks[index - 1];
    if (!previous || !block.conditional) continue;
    const at = { dimension: block.dimension, pos: block.pos };
    const behind = commandBlockBehind(block);
    if (!behind?.every((v, axis) => v === previous.pos[axis])) return { at, reason: "条件付きブロックが実行順の直前以外の成否を参照する" };
    if (index > 1 && !previous.auto) return { at, reason: "条件付きブロックがレッドストーン待ちのブロックに残る成否を参照する" };
  }

  const steps: RuntimeChain["blocks"] = [];
  for (const [index, block] of blocks.entries()) {
    const at = { dimension: block.dimension, pos: block.pos };
    const step = { pos: block.pos, facing: block.facing!, conditional: block.conditional, auto: block.auto };
    const source = block.command.trim();
    if (!source) { steps.push(step); continue; }
    const consumes: Consumer = blocks[index + 1]?.conditional ? "success" : false;
    const parsed = ctx.parser.parse(source);
    if (!parsed.ok) {
      // Java fails only this block and runs the rest of the chain (scenario convert/chain-skipped-blocks). A step
      // without a command fails the same way, so a following conditional block can consume it (#760).
      const reason = `Java コマンドを解析できない: ${parsed.error.message}`;
      if (blocks.length < 2) return { at, reason };
      skipped.push({ at, reason });
      steps.push(step);
      continue;
    }
    const normalized = normalizeCommandIR(toCommandIR(source, parsed.nodes), grammarVersion);
    if (!normalized.ok) return { at, reason: normalized.reason };
    setIrTextFormat(normalized.ir, textFormat);
    prepareClickText(normalized.ir, ctx);
    const sign = prepareBlockPlacement(normalized.ir, ctx);
    prepareBlockPredicates(normalized.ir, ctx.mappings);
    prepareItemBlocks(normalized.ir, ctx.mappings);
    if (sign && "reason" in sign) {
      // Without the placement the runtime would delegate a plain sign, so the step carries no command and fails (#760).
      if (consumes || blocks.length < 2) return { at, reason: sign.reason };
      skipped.push({ at, reason: sign.reason });
      steps.push(step);
      continue;
    }
    let native: string | undefined;
    if (unsupportedStep(normalized.ir)) {
      const translated = rewriteCommand(source, ctx);
      if (translated.status === "rewritten" || translated.status === "unchanged") {
        if (consumes) deferred = successDeferred = true;
        native = translated.command;
        record(normalized.ir.command);
      }
    }
    if (native === undefined) {
      blockSkip = blockUnresolved = undefined;
      const reason = assess(normalized.ir, consumes, fromBlock, new Set(), executorKinds.none);
      if (reason) return { at, reason };
      if (blockSkip !== undefined) skipped.push({ at, reason: blockSkip });
      else if (blockUnresolved !== undefined) unresolved.push({ at, reason: blockUnresolved });
    }
    try {
      const command = serializeCommandIR({ grammarVersion, textFormat, ir: normalized.ir });
      steps.push({ ...step, command, ...(native === undefined ? {} : {native}) });
    } catch (error) {
      return { at, reason: `変換済み IR をパックに格納できない: ${String(error)}` };
    }
  }
  // A chain whose every command fails would only hide that nothing runs.
  if (skipped.length && skipped.length === blocks.filter(block => block.command.trim()).length) return skipped[0]!;
  return {
    chain: { dimension: blocks[0].dimension, blocks: steps, nativeCommands: [...delegates], ...(deferred ? { deferred: true as const } : {}) },
    deferred: successDeferred ? "success" : nbtDeferred ? "nbt" : rewardDeferred ? "reward" : macroDeferred ? "macro" : deferred ? "reads" : false,
    skipped,
    unresolved,
  };
}
