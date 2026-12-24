import type { BlockTags } from "./block-tags.ts";
import type { LecternStructures } from "./lectern-structures.ts";
import { ChainAssessment, unsupportedChainStep, type ChainDeferral, type Consumer } from "./chain-assessment.ts";
import {
  commandBlockBehind, commandBlockLinks, normalizeCommandIR, prepareBlockPlacement, prepareBlockPredicates, prepareClickText, prepareFallingBlocks, prepareItemBlocks, rewriteCommand, serializeCommandIR, setIrTextFormat, toCommandIR,
  type CommandBlockInfo, type CommandIR, type RewriteContext, type RuntimeChain, type RuntimeState, type TextFormat,
} from "@je2be/core";

export { delegatedResult, readAfterDelegation } from "./chain-assessment.ts";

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
/** Same-chunk repeaters that share state (#1241). */
export const deferredRepeatOrder = "同じチャンクのリピートと同じ状態を読み書きするため、Java の順で動くように、チェーン全体をその tick のコマンドブロックの後に実行する";
export const deferredReads = "ワールドの読み取りに書き込み可能な段階が必要なため、チェーン全体をその tick のコマンドブロックの後に実行する";
export const deferredReward = "進捗の報酬関数に BE へ委譲する命令があるため、チェーン全体をその tick のコマンドブロックの後に実行する";
export const deferredTrigger = "BE に任せた命令が進捗を達成すると、次の命令の前に報酬関数を実行するため、チェーン全体をその tick のコマンドブロックの後に実行する";
export const deferredMacro = "呼び出す関数のマクロ命令を実行時に BE へ委譲するため、チェーン全体をその tick のコマンドブロックの後に実行する";
export const deferredBedrock = "呼び出す関数が BE 側の実装（Tier3）で、書き込み可能なフェーズが必要なため、チェーン全体をその tick のコマンドブロックの後に実行する";
export const deferredNbt = "看板・容器の配置、NBT の更新・文字への展開またはアイテムの操作に書き込み可能なフェーズが必要なため、チェーン全体をその tick のコマンドブロックの後に実行する";

type CompiledChain = { chain: RuntimeChain; deferred: ChainDeferral; skipped: SkippedBlock[]; unresolved: SkippedBlock[] };
type ChainStep = RuntimeChain["blocks"][number];
const siteOf = (block: CommandBlockInfo): Site => ({ dimension: block.dimension, pos: block.pos });

/** A conditional block must read the success of the block that ran just before it. */
function conditionalRejection(blocks: NonemptyChain): SkippedBlock | undefined {
  for (const [index, block] of blocks.entries()) {
    const previous = blocks[index - 1];
    if (!previous || !block.conditional) continue;
    const at = siteOf(block);
    const behind = commandBlockBehind(block);
    if (!behind?.every((v, axis) => v === previous.pos[axis])) return { at, reason: "条件付きブロックが実行順の直前以外の成否を参照する" };
    if (index > 1 && !previous.auto) return { at, reason: "条件付きブロックがレッドストーン待ちのブロックに残る成否を参照する" };
  }
}

type PreparedLine = { ir: CommandIR } | { reason: string; /** The block fails alone, like a Java command failing at run time. */ skippable: boolean };

/** Parse a block's command and resolve what the runtime needs from the mappings. */
function prepareLine(source: string, ctx: RewriteContext, grammarVersion: string, textFormat: TextFormat, consumes: Consumer): PreparedLine {
  const parsed = ctx.parser.parse(source);
  // Java fails only this block and runs the rest of the chain (scenario convert/chain-skipped-blocks). A step
  // without a command fails the same way, so a following conditional block can consume it (#760).
  if (!parsed.ok) return { reason: `Java コマンドを解析できない: ${parsed.error.message}`, skippable: true };
  const normalized = normalizeCommandIR(toCommandIR(source, parsed.nodes), grammarVersion);
  if (!normalized.ok) return { reason: normalized.reason, skippable: false };
  const { ir } = normalized;
  setIrTextFormat(ir, textFormat);
  prepareClickText(ir, ctx);
  const sign = prepareBlockPlacement(ir, ctx);
  prepareBlockPredicates(ir, ctx.mappings);
  prepareItemBlocks(ir, ctx.mappings);
  prepareFallingBlocks(ir, ctx);
  // Without the placement the runtime would delegate a plain sign, so the step carries no command and fails (#760).
  return sign && "reason" in sign ? { reason: sign.reason, skippable: !consumes } : { ir };
}

/** The whole line as one BE command, for a line with a step the runtime cannot evaluate. */
function nativeLine(source: string, ir: CommandIR, ctx: RewriteContext): string | undefined {
  if (!unsupportedChainStep(ir)) return;
  const translated = rewriteCommand(source, ctx);
  return translated.status === "rewritten" || translated.status === "unchanged" ? translated.command : undefined;
}

export function compileRuntimeChain(
  blocks: NonemptyChain,
  ctx: RewriteContext,
  grammarVersion: string,
  textFormat: TextFormat,
  functions: RuntimeState,
  datapackNative: ReadonlyMap<string, string>,
  lecterns?: LecternStructures,
  blockTags?: BlockTags,
  omittedFunctions?: ReadonlySet<string>,
): CompiledChain | SkippedBlock {
  const conditional = conditionalRejection(blocks);
  if (conditional) return conditional;
  const single = blocks.length < 2;
  const assessment = new ChainAssessment({ ctx, grammarVersion, functions, datapackNative, lecterns, blockTags, omittedFunctions, single });
  // Blocks that fail like a Java command failing at run time (#747). Only a chain with other blocks keeps them.
  const skipped: SkippedBlock[] = [];
  const unresolved: SkippedBlock[] = [];
  const steps: ChainStep[] = [];
  for (const [index, block] of blocks.entries()) {
    const at = siteOf(block);
    const step: ChainStep = { pos: block.pos, facing: block.facing!, conditional: block.conditional, auto: block.auto };
    const source = block.command.trim();
    if (!source) { steps.push(step); continue; }
    const consumes: Consumer = blocks[index + 1]?.conditional ? "success" : false;
    const line = prepareLine(source, ctx, grammarVersion, textFormat, consumes);
    if ("reason" in line) {
      if (single || !line.skippable) return { at, reason: line.reason };
      skipped.push({ at, reason: line.reason });
      steps.push(step);
      continue;
    }
    const native = nativeLine(source, line.ir, ctx);
    if (native !== undefined) assessment.delegateBlock(line.ir, consumes);
    else {
      const result = assessment.assessBlock(line.ir, consumes);
      if (result.reason) return { at, reason: result.reason };
      if (result.skipped !== undefined) skipped.push({ at, reason: result.skipped });
      else if (result.unresolved !== undefined) unresolved.push({ at, reason: result.unresolved });
    }
    try {
      const command = serializeCommandIR({ grammarVersion, textFormat, ir: line.ir });
      steps.push({ ...step, command, ...(native === undefined ? {} : { native }) });
    } catch (error) {
      return { at, reason: `変換済み IR をパックに格納できない: ${String(error)}` };
    }
  }
  // A chain whose every command fails would only hide that nothing runs.
  if (skipped.length && skipped.length === blocks.filter(block => block.command.trim()).length) return skipped[0]!;
  const deferred = assessment.deferral;
  return {
    chain: { dimension: blocks[0].dimension, blocks: steps, nativeCommands: [...assessment.delegates], ...(deferred ? { deferred: true as const } : {}) },
    deferred, skipped, unresolved,
  };
}
