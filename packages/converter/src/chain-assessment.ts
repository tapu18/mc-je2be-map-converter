import type { BlockTags } from "./block-tags.ts";
import type { LecternStructures } from "./lectern-structures.ts";
import {
  achievableAdvancements, blockItemValueRejection, entityItemValueRejection, itemWriteWarnings, blockNbtNeedsWritablePhase, equipmentReadWarnings, chainHostProfile, clickRelationError, countsFilledBlocks, delegatedResultKnown, entityNbtNeedsWritablePhase, frameSelectorWarnings, executorAfter, executorKinds, followExecutor, gameRuleSettingResult, irGrammarVersion, irTextFormat, isBlockDataStep, isGameRuleQuery, isItemCondition, itemCommandRejection, itemRuntime, lecternJavaVersion, lecternPlacement, lootCommandRejection, lostStateWarnings, noAiLineRejection, nativeBlockConditionSource, nbtTextRuntime, ownedTerminalRejection, predicateReferences, profileText, profileHost, readAdvancementCommand, rewriteCommand, rewriteNativeCommand, rewritesAtRunTime, runtimeFamilies, selectorNameWarnings, staticExecuteRejection, terminalRoute, uncompilableStep, unconvertedOutcomes, wholeItemReadWarnings,
  volumeIssue,
  type CommandIR, type ExecutorKinds, type RewriteContext, type RuntimeState,
} from "@je2be/core";

/** BE reports only `successCount`, not Java's result value. */
export const delegatedResult = "BE に任せた命令の結果の値（execute store result など）を後ろの命令が使う。BE では成否の数しか得られない";
/** A function line in an old form that the converter could not bring to the current version (#1384). */
export const unconvertedOutcome = "呼び出し先の関数に、新しい版の形に直せない旧版の行があり、その行の結果（execute store の書き込み先か、return で終わる関数の戻り値）を静的に判定できない";
/** A macro line whose outcome a caller uses cannot run, or returns a number Bedrock does not tell. */
const macroOutcome = "呼び出し先のマクロ命令の結果を後ろの命令が使い、静的に判定できない";
/** A macro line in a called function that may store such a value. It fails alone at run time (#1638). */
export const macroDelegatedResult = "マクロ命令が、BE に任せた命令の結果の値を execute store result で使う";
/** A macro line whose called function depends on its values, so what the call returns is unknown (#1638). */
export const macroCallResult = "マクロ命令が、値で決まる関数の結果を execute store result で使う";
/**
 * In the launcher callback, delegated commands run at the next writable phase, so a later runtime read would see the
 * world before them (#364). A chain whose runtime reads entities after a delegation moves whole to the writable phase,
 * where delegations run synchronously (#370, #400). Other block reads remain unsupported.
 */
export const readAfterDelegation = "委譲したブロックの書き込みの後に、未対応のブロック読み取りがある";

/** How a later step uses an outcome. `result` needs the value; `success` only whether it succeeded. */
export type Consumer = false | "success" | "result";
/** Why a chain moves whole to the writable phase, or false when it runs in place. */
export type ChainDeferral = false | "reads" | "success" | "nbt" | "reward" | "trigger" | "macro" | "bedrock";
type ExecuteStep = CommandIR["context"][number];
/** How a line is reached: who consumes its outcome, whose rewrites delegate it, the functions it is in, and what executes it. */
type Frame = { consumes: Consumer; origin: "block" | "datapack"; stack: Set<string>; executor: ExecutorKinds };

type Nodes = CommandIR["context"][number]["nodes"];
type Writes = { entities: boolean; blocks: boolean };
/** Delegated commands that change neither entities nor blocks. */
const inert = new Set(["say", "tellraw", "title", "tell", "msg", "w", "me", "playsound", "stopsound", "particle", "gamerule", "difficulty", "time", "weather", "bossbar", "random"]);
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

/** What the line's stores and its caller together use of the terminal's outcome. */
function storeConsumer(ir: CommandIR, consumes: Consumer): Consumer {
  for (const step of ir.context) {
    if (step.kind === "store") consumes = step.nodes[0]?.name === "success" && consumes !== "result" ? "success" : "result";
  }
  return consumes;
}

/** The function of a macro line, and the line as written. Its IR holds a sample value in each hole. */
function macroSite(ir: CommandIR, { stack }: Frame): string {
  let line = ir.source;
  for (const { start, end, parts } of [...ir.macro!.arguments].sort((a, b) => b.start - a.start)) {
    line = line.slice(0, start) + parts.map(part => typeof part === "string" ? part : `$(${part.key})`).join("") + line.slice(end);
  }
  return `${[...stack].at(-1)}: $${line}`;
}

const isCondition = (step: ExecuteStep) => step.kind === "if" || step.kind === "unless";
const isBlockCondition = (step: ExecuteStep) => ["block", "blocks"].includes(step.nodes[0]?.name ?? "");
const readsBlockCondition = (step: ExecuteStep) =>
  isCondition(step) && (isBlockCondition(step) || isBlockDataStep(step) || ["loaded", "biome"].includes(step.nodes[0]?.name ?? ""));
// The bundled host's capabilities while a chain runs, shared with data pack diagnostics and coverage (#624).
const host = profileHost(chainHostProfile);
/** The first execute step the runtime cannot evaluate while a chain runs, in the line's own text format. */
export const unsupportedChainStep = (ir: CommandIR): ExecuteStep | undefined => uncompilableStep(ir, host, irTextFormat(ir));

export type ChainAssessmentOptions = {
  ctx: RewriteContext;
  grammarVersion: string;
  functions: RuntimeState;
  datapackNative: ReadonlyMap<string, string>;
  lecterns?: LecternStructures | undefined;
  /** Without them, the block tags of conditions are not checked (#1275). */
  blockTags?: BlockTags | undefined;
  /** Functions, and tags as `#id`, of the data packs that the converter left out. Java may run them, so what a call returns is unknown (#1379). */
  omittedFunctions?: ReadonlySet<string> | undefined;
  /** A lone block has no rest of the chain to keep, so a line that cannot run rejects it instead of being skipped. */
  single: boolean;
  /** Told each function line that stops the chain. The lines after it are then followed too, instead of ending the judgement (#1385). */
  onStop?: ((stop: FunctionStop) => void) | undefined;
};
/** `line` is the 1-based line of the function file. */
export type FunctionStop = { function: string; line: number; reason: string };

/**
 * Follows the lines of one chain in execution order, through the functions they call, and collects what BE runs for it
 * and whether it needs the writable phase. Methods that judge a line return the reason the chain cannot run, if any.
 */
export class ChainAssessment {
  readonly delegates = new Map<string, string>();
  private readonly options: ChainAssessmentOptions;
  /** Set once the chain, in execution order, has deferred a BE command it cannot run on the spot. */
  private readonly delegated: Writes = { entities: false, blocks: false };
  /** Entity reads after writes (#370), or native block predicates (#400), require a writable phase. */
  private deferred = false;
  /** Set once a delegated command's success is consumed later (#93 decision 2). */
  private successDeferred = false;
  private nbtDeferred = false;
  private rewardDeferred = false;
  private triggerDeferred = false;
  private macroDeferred = false;
  private bedrockDeferred = false;
  private rewardDepth = 0;
  /** Function calls already followed, by everything their judgement depends on. Judging one again adds nothing. */
  private readonly followed = new Set<string>();
  /** Functions called again while they were being followed (#1340). */
  private readonly recursive = new Set<string>();
  /** Why the current block fails like a Java command failing at run time (#747). */
  private blockSkip: string | undefined;
  private blockUnresolved: string | undefined;

  constructor(options: ChainAssessmentOptions) {
    this.options = options;
  }

  get deferral(): ChainDeferral {
    if (this.successDeferred) return "success";
    if (this.nbtDeferred) return "nbt";
    if (this.rewardDeferred) return "reward";
    if (this.triggerDeferred) return "trigger";
    if (this.macroDeferred) return "macro";
    if (this.bedrockDeferred) return "bedrock";
    return this.deferred ? "reads" : false;
  }

  /** Judge a command block's line. `skipped` fails at run time; `unresolved` may fail for its executor (#1064). */
  assessBlock(ir: CommandIR, consumes: Consumer): { reason?: string | undefined; skipped?: string | undefined; unresolved?: string | undefined } {
    this.blockSkip = this.blockUnresolved = undefined;
    const reason = this.assess(ir, { consumes, origin: "block", stack: new Set(), executor: executorKinds.none });
    return { reason, skipped: this.blockSkip, unresolved: this.blockUnresolved };
  }

  /** A block whose whole line BE runs, because the runtime cannot evaluate one of its steps. */
  delegateBlock(ir: CommandIR, consumes: Consumer): void {
    if (consumes) this.deferForSuccess();
    this.record(ir.command);
  }

  private deferForNbt(): void {
    this.deferred = this.nbtDeferred = true;
  }

  private deferForSuccess(): void {
    this.deferred = this.successDeferred = true;
  }

  /**
   * A line that neither the runtime nor BE can run fails like a Java command that fails at run time, as in data pack
   * execution (#353, #679), unless a later step consumes its outcome. A function line is already in the data pack
   * report; a command block is reported as skipped (#747).
   */
  private skip(reason: string, { consumes, stack }: Frame): string | undefined {
    if (consumes) return reason;
    if (!stack.size) {
      if (this.options.single) return reason;
      this.blockSkip ??= reason;
    }
    return undefined;
  }

  /** Reads that still lack a writable-phase implementation must reject a preceding block write. */
  private read(nodes: Nodes, blocks: boolean): string | undefined {
    const seen = readsWorld(nodes, blocks, this.delegated);
    if (seen.blocks) return readAfterDelegation;
    if (seen.entities) this.deferred = true;
    return undefined;
  }

  private record(command: CommandIR["command"]): void {
    const written = writes(command);
    this.delegated.entities ||= written.entities;
    this.delegated.blocks ||= written.blocks;
  }

  private nativeCommand(source: string, origin: Frame["origin"]): string | undefined {
    if (origin === "datapack") return this.options.datapackNative.get(source);
    const converted = rewriteNativeCommand(source, this.options.ctx);
    return converted.status === "unchanged" || converted.status === "rewritten" ? converted.command : undefined;
  }

  private assess(ir: CommandIR, frame: Frame): string | undefined {
    const { mappings } = this.options.ctx;
    // The line fails alone (#1384). Only what it stores, or whether and with what it ends its function, stays unknown.
    const unknown = unconvertedOutcomes(ir);
    if (unknown) return unknown.has("store") || unknown.has("return") && frame.consumes ? unconvertedOutcome : undefined;
    if (ir.macro) return this.assessMacro(ir, frame);
    // A store consumes the line's outcome even when the caller does not.
    const own: Frame = ir.context.some(step => step.kind === "store") ? { ...frame, consumes: "result" } : frame;
    const rejection = this.staticRejection(ir, frame);
    if (rejection) return this.skip(rejection, own);
    // As for click relations, a function line's open target is in the data pack report (#1180).
    if (!frame.stack.size) this.blockUnresolved ??= equipmentReadWarnings(ir, { executorless: frame.executor === executorKinds.none })[0] ?? itemWriteWarnings(ir)[0] ?? wholeItemReadWarnings(ir)[0] ?? selectorNameWarnings(ir)[0] ?? frameSelectorWarnings(ir)[0];
    const condition = this.delegateBlockConditions(ir);
    if (condition) return condition;
    const unsupported = unsupportedChainStep(ir);
    if (unsupported) return this.skip(`ランタイムで未対応の execute ${unsupported.kind} ${unsupported.nodes[0]?.name ?? ""}`.trimEnd(), own);
    const tag = this.options.blockTags?.rejection(ir);
    if (tag) return this.skip(tag, own);
    // A function line's ambiguous tag is in the data pack report.
    if (!frame.stack.size) this.blockUnresolved ??= this.options.blockTags?.warnings(ir)[0] ?? lostStateWarnings(ir, mappings)[0];
    // Predicate resources can hide block/entity reads behind references. Evaluate the whole chain in the writable
    // phase, so native writes earlier in the chain (or an earlier fork) are visible through those resources.
    if (predicateReferences(ir).length) this.deferred = true;
    const blockItems = blockItemValueRejection(ir, mappings) ?? entityItemValueRejection(ir, mappings);
    if (blockItems) return this.skip(blockItems, own);
    if (entityNbtNeedsWritablePhase(ir) || blockNbtNeedsWritablePhase(ir)) this.deferForNbt();
    const before = { ...this.delegated };
    const reason = this.assessLine(ir, 0, frame);
    if (reason) return reason;
    // The runtime runs the rest of the line per selected entity, so a later fork reads after an earlier fork's delegation.
    const fork = ir.context.findIndex(forks);
    if (fork >= 0 && (before.entities !== this.delegated.entities || before.blocks !== this.delegated.blocks)) return this.assessLine(ir, fork + 1, frame);
  }

  /**
   * The runtime instantiates a macro line and delegates its terminal at run time (#452). Its writes are unknown, and
   * the writable phase runs the delegation synchronously, so the line's own stores get its outcome (#1638).
   */
  private assessMacro(line: CommandIR, frame: Frame): string | undefined {
    this.deferred = this.macroDeferred = true;
    this.delegated.entities = this.delegated.blocks = true;
    let ir = line;
    let consumes = storeConsumer(ir, false);
    // Only a `return` hands the outcome to the caller (#468).
    let returned: Consumer = false;
    while (ir.command?.name === "return") {
      if (!ir.command.run) return;
      ir = ir.command.run;
      returned = frame.consumes;
      consumes = storeConsumer(ir, consumes === "result" ? consumes : returned || consumes);
    }
    const { command } = ir;
    if (!consumes || !command) return;
    const holes = line.macro!.arguments;
    if (command.name === "function") {
      const target = command.nodes[0];
      const open = holes.some(hole => target && hole.start < target.end && hole.end > target.start);
      if (!open) return this.assessFunction(target?.value, { ...frame, consumes, executor: executorKinds.unknown });
      if (returned) return macroOutcome;
      if (consumes === "result") this.blockUnresolved ??= `${macroCallResult}: ${macroSite(line, frame)}`;
      return;
    }
    const route = terminalRoute(ir).kind;
    // The data pack report has a line that always fails. Its own stores see the failure, but a caller would act on it.
    if (route === "rejected" || route === "world" && !rewritesAtRunTime(command.name)) return returned ? macroOutcome : undefined;
    if (consumes !== "result" || route !== "world" || delegatedResultKnown(command, holes)) return;
    if (returned) return macroOutcome;
    this.blockUnresolved ??= `${macroDelegatedResult}: ${macroSite(line, frame)}`;
  }

  /** The line's executor and the rejections shared with data pack lines (`line-capability.ts`). */
  private staticRejection(ir: CommandIR, { stack, executor }: Frame): string | undefined {
    const { sites: relations, noAi } = followExecutor(ir, executor);
    // Function lines whose executor stays open are in the data pack report.
    if (relations[0] && !stack.size) this.blockUnresolved ??= clickRelationError(relations[0].relation);
    if (noAi.length && !stack.size) this.blockUnresolved ??= noAiLineRejection.error;
    if (noAi.includes("unsupported")) return noAiLineRejection.error;
    const relation = relations.find(site => site.verdict === "unsupported");
    if (relation) return clickRelationError(relation.relation);
    const rejection = staticExecuteRejection(ir, { mappings: this.options.ctx.mappings });
    // Item conditions up to the rejected step need the writable phase. A rejection without a step precedes them all.
    const judged = !rejection ? ir.context : rejection.step ? ir.context.slice(0, ir.context.indexOf(rejection.step) + 1) : [];
    if (judged.some(isItemCondition)) this.deferForNbt();
    return rejection?.error;
  }

  /**
   * Offer the line's block conditions to BE, which evaluates them in the writable phase. The runtime checks one with a
   * `bedrockPredicate` itself: `Block.matches` tests the same BE states for a fraction of a command's cost (#1411).
   */
  private delegateBlockConditions(ir: CommandIR): string | undefined {
    const { ctx } = this.options;
    for (const step of ir.context.filter(readsBlockCondition)) {
      const predicate = step.nodes[2]?.value;
      if (predicate?.kind === "block" && !predicate.tag && !ctx.mappings?.blockProperties(predicate.id)) {
        return "ブロック条件に対応する Java ブロックが対応表にない";
      }
      const matched = predicate?.kind === "block" && !predicate.nbt && predicate.bedrockPredicate;
      if (!matched && isBlockCondition(step) && (ir.command || ir.context.at(-1) !== step)) {
        const source = nativeBlockConditionSource(step, ir.source);
        const translated = rewriteCommand(source, ctx);
        if (translated.status === "rewritten" || translated.status === "unchanged") {
          this.delegates.set(source, `${translated.command} run gamerule commandblockoutput`);
        }
      }
      // Run the read in the writable phase so preceding delegates have taken effect.
      this.deferred = true;
    }
  }

  /** The line's steps from `from` on, in order, then its command. */
  private assessLine(ir: CommandIR, from: number, frame: Frame): string | undefined {
    for (const [index, step] of ir.context.entries()) {
      if (index < from) continue;
      if (step.kind === "store" && ["entity", "block"].includes(step.nodes[1]?.name ?? "")) this.deferForNbt();
      // Script API spawns need the writable phase, like the summon command (#963).
      if (step.kind === "summon") this.deferForNbt();
      if (step.kind === "on" && this.delegated.entities) this.deferred = true;
      const reason = this.read(step.nodes, !readsBlockCondition(step) && isCondition(step));
      if (reason) return reason;
      if (isCondition(step) && step.nodes[0]?.name === "function") {
        // `if function` passes on a nonzero return value, which a delegation gives exactly when it succeeds.
        const reason = this.assessFunction(step.nodes[1]?.value, { ...frame, consumes: "success", executor: executorAfter(ir.context.slice(0, index), frame.executor) });
        if (reason) return reason;
      }
    }
    const consumes = storeConsumer(ir, frame.consumes);
    if (!ir.command) return;
    return this.assessCommand(ir, ir.command, { ...frame, consumes, executor: executorAfter(ir.context, frame.executor) });
  }

  private assessCommand(ir: CommandIR, command: NonNullable<CommandIR["command"]>, frame: Frame): string | undefined {
    if (command.name === "function") return this.assessFunction(command.nodes[0]?.value, frame);
    if (command.name === "return") return command.run && this.assess(command.run, frame);
    const { lecterns } = this.options;
    const lectern = lecternPlacement(command);
    if (lectern && lecterns) return this.assessLectern(ir, lectern, lecterns, frame);
    const block = command.nodes[1]?.value;
    if (command.name === "setblock" && block?.kind === "block" && (block.sign || block.container)) {
      this.deferForNbt();
      return;
    }
    const advancement = readAdvancementCommand(ir);
    if (advancement) {
      const reason = this.read(command.nodes, false);
      return reason || !advancement.grant ? reason : this.assessRewards(advancement, frame);
    }
    // Forms, and the rewrite of a text whose values the runtime has read (#840), need the writable phase.
    if (command.name === "tellraw" && command.nodes.some(n => n.value?.kind === "text" && n.value.clicks)
      || nbtTextRuntime.assess({ status: "parsed", ir }).status === "runtime") this.deferForNbt();
    const itemRejection = itemCommandRejection(ir, this.options.ctx.mappings) ?? lootCommandRejection(ir, this.options.functions.lootTables);
    if (itemRejection) return this.skip(itemRejection, frame);
    if (command.name === "loot") {
      this.deferForNbt();
      if (command.nodes[0]?.name === "spawn") this.delegated.entities = true;
      return;
    }
    if (itemRuntime.assess({ status: "parsed", ir }).status === "runtime") {
      this.deferForNbt();
      if (command.name === "give") this.delegated.entities = true; // An overflow stack can become a dropped item.
      return;
    }
    if (runtimeFamilies.some(family => family.assess({ status: "parsed", ir }).status === "runtime")) return this.assessRuntimeCommand(ir, command);
    return this.delegate(ir, command, frame);
  }

  private assessLectern(ir: CommandIR, lectern: NonNullable<ReturnType<typeof lecternPlacement>>, lecterns: LecternStructures, frame: Frame): string | undefined {
    // The runtime has no other way to place the book, and BE rejects the lectern rewrite, so the line fails (#760).
    if ("reason" in lectern) return this.skip(lectern.reason, frame);
    const version = frame.origin === "block" ? this.options.grammarVersion : irGrammarVersion(ir);
    if (version !== lecternJavaVersion) return this.skip("本入り書見台の変換は Java 26.3 のコマンドに対応", frame);
    if (frame.origin === "block") {
      // Listing the stops of a rejected chain must not add structures to the pack.
      if (!this.options.onStop) lecterns.add(lectern.book);
    }
    else if (!lecterns.ids.has(JSON.stringify(lectern.book))) {
      return this.skip("本入り書見台の構造が対象の Java 文法から生成されていない", frame);
    }
    this.deferForNbt();
  }

  /** The reward functions of the advancements a command grants. */
  private assessRewards({ mode, id }: NonNullable<ReturnType<typeof readAdvancementCommand>>, frame: Frame): string | undefined {
    const { advancements, functions } = this.options.functions;
    const rewards = new Set(advancements.select(mode, id).map(granted => advancements.definitions.get(granted)?.reward));
    for (const reward of rewards) {
      if (!reward || !functions.has(reward)) continue;
      this.rewardDepth++;
      const reason = this.assessFunction({ kind: "resource", id: reward, tag: false }, { ...frame, consumes: false, executor: executorKinds.player });
      this.rewardDepth--;
      if (reason) return reason;
    }
  }

  /** A command a runtime family runs. */
  private assessRuntimeCommand(ir: CommandIR, command: NonNullable<CommandIR["command"]>): string | undefined {
    // A game rule set earlier in the chain takes effect at the delegation, so read it in the writable phase (#898).
    if (isGameRuleQuery(command)) this.deferred = true;
    // Script API spawns and kills, and commands delegated per selected entity (#608), need the writable phase.
    if (["summon", "kill", "tag", "effect", "tp", "teleport", "rotate", "spectate", "attribute", "damage", "experience", "xp", "tellraw"].includes(command.name)) this.deferForNbt();
    // The name of a boss bar is resolved when it is set, like the text of a tellraw with nbt components (#949).
    if (command.name === "bossbar" && command.nodes.some(({ value }) => value?.kind === "text" && profileText(value.value).kinds.has("nbt"))) this.deferForNbt();
    const terminal = { ...ir, context: [] };
    // These reads use Script API in the writable phase, after the preceding delegate.
    if (entityNbtNeedsWritablePhase(terminal) || blockNbtNeedsWritablePhase(terminal)) return;
    return this.read(command.nodes, true);
  }

  /** A command only BE can run. */
  private delegate(ir: CommandIR, command: NonNullable<CommandIR["command"]>, frame: Frame): string | undefined {
    const rejection = ownedTerminalRejection(ir);
    if (rejection) return this.skip(rejection.error, frame);
    const native = this.nativeCommand(ir.source, frame.origin);
    const volume = volumeIssue(command, true);
    if (volume?.severity === "unsupported") return this.skip(volume.message, frame);
    if (native === undefined) return this.skip(`ランタイム実行・BE への委譲ともに未対応: ${command.name}`, frame);
    // The runtime knows the result of a game rule setting once BE accepts it (#898), and counts filtered fills (#1085) and cleared items (#1316).
    if (frame.consumes === "result" && gameRuleSettingResult(command) === undefined && !countsFilledBlocks(command) && command.name !== "clear") return delegatedResult;
    // A reward can delegate without making the grant's own result unknown.
    if (this.rewardDepth) this.deferred = this.rewardDeferred = true;
    // The command achieves an advancement at once, and Java runs the reward before the next line (#1239).
    const { advancements } = this.options.functions;
    if (achievableAdvancements(command, advancements.definitions).some(id => advancements.definitions.get(id)!.reward)) this.deferred = this.triggerDeferred = true;
    if (frame.consumes) this.deferForSuccess();
    const previous = this.delegates.get(ir.source);
    if (previous !== undefined && previous !== native) return "同一の命令に複数の BE への委譲先がある";
    this.delegates.set(ir.source, native);
    this.record(command);
  }

  /**
   * A call of a function the packs do not have fails alone at run time, with the outcome Java gives it, so a later step
   * may consume it (#1379). What a function the converter left out would return in Java is unknown.
   */
  private assessMissingFunction(id: string, frame: Frame): string | undefined {
    const kind = id.startsWith("#") ? "関数タグ" : "関数";
    if (this.options.omittedFunctions?.has(id)) return this.skip(`呼び出し先の${kind}が変換から除外されている: ${id}`, frame);
    return this.skip(`呼び出し先の${kind}が見つからない: ${id}`, { ...frame, consumes: false });
  }

  private assessFunction(target: Nodes[number]["value"], frame: Frame): string | undefined {
    const { consumes, stack, executor } = frame;
    const { functions, functionTags, bedrockFunctions } = this.options.functions;
    if (target?.kind !== "resource") return "呼び出し先の関数・タグが見つからない";
    const ids = target.tag ? functionTags.get(target.id) : [target.id];
    if (!ids) return this.assessMissingFunction(`#${target.id}`, frame);
    // One missing function fails the whole call before any other function of the tag runs.
    const missing = ids.find(id => !functions.has(id));
    if (missing !== undefined) return this.assessMissingFunction(missing, frame);
    for (const id of ids) {
      const lines = functions.get(id)!;
      if (bedrockFunctions.has(id)) {
        // The implementation runs synchronously in the writable phase, so later reads see its writes (#1152).
        // Its writes are unknown, like a delegated macro line (#1173).
        this.deferred = this.bedrockDeferred = true;
        this.delegated.entities = this.delegated.blocks = true;
        continue;
      }
      if (stack.has(id)) this.recursive.add(id);
      else if (stack.size >= 128) return "関数呼び出しがランタイムの深さ制限を超える";
      const reason = this.followFunction(id, lines, { consumes, origin: "datapack", stack: new Set(stack).add(id), executor });
      if (reason) return reason;
    }
  }

  /**
   * The runtime decides at run time how often a function calls itself and what it returns, so only what its lines need
   * is judged here (#1340). An inner call runs all of the function before the outer call's remaining lines, so the
   * lines are followed again until the writes they may see stop growing.
   */
  private followFunction(id: string, lines: readonly CommandIR[], frame: Frame): string | undefined {
    for (;;) {
      const { entities, blocks } = this.delegated;
      const call = JSON.stringify([id, frame.consumes, frame.executor, this.rewardDepth > 0, entities, blocks]);
      if (this.followed.has(call)) return;
      this.followed.add(call);
      for (const [index, line] of lines.entries()) {
        const reason = this.assess(line, frame);
        if (!reason) continue;
        const { onStop, functions } = this.options;
        if (!onStop) return reason;
        const read = functions.functions.read(id);
        onStop({ function: id, line: (read?.ok ? read.numbers?.[index] : undefined) ?? index + 1, reason });
      }
      if (!this.recursive.has(id)) return;
    }
  }
}
