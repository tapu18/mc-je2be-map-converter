import { irGrammarVersion } from "../../command/ir-codec.ts";
import { isEarlierJavaRelease } from "../../command/java-release.ts";
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";
import { BEDROCK_BLOCK_LIMIT } from "../block/volume.ts";
import { bedrockGameRule, gameRuleByJavaName, unsupportedGameRuleEffect } from "./rules.ts";

type Command = NonNullable<CommandIR["command"]>;

export function gameRuleValue(node: ParsedNode | undefined): boolean | number | undefined {
  const value = node?.value;
  return value?.kind === "bool" || value?.kind === "number" ? value.value : undefined;
}

const ACCEPTED = "値は受け取るが、BE の動作は変わらない";
/** The warning for a setting the runtime accepts without an effect. */
export const acceptedGameRule = (reason: string): string => `${reason}。${ACCEPTED}`;
export const isAcceptedGameRule = (message: string): boolean => message.endsWith(ACCEPTED);

/**
 * Java's result of `gamerule <rule> <value>` is the value itself, 1 or 0 for a boolean. BE's `runCommand` returns only
 * the success count, so the runtime replaces it when a delegated setting succeeds (#898).
 */
export function gameRuleSettingResult(command: Command): number | undefined {
  const value = command.name === "gamerule" ? gameRuleValue(command.nodes[1]) : undefined;
  return value === undefined ? undefined : Number(value);
}

/**
 * Java's outcome of a delegated setting, once BE accepts it. Call before the delegation: since Java 26.3, setting the
 * value a rule already has fails, and BE reports a success for it (#898). The setting itself is always delegated,
 * because an earlier command of a chain may still be waiting to change the rule.
 */
export function gameRuleSetting(state: RuntimeState, ir: CommandIR): ExecutionResult | undefined {
  const command = ir.command;
  const result = command && gameRuleSettingResult(command);
  if (!command || result === undefined) return;
  const rule = gameRuleByJavaName(command.nodes[0]!.name)?.rule;
  const mapped = rule && bedrockGameRule(rule, gameRuleValue(command.nodes[1]));
  const version = irGrammarVersion(ir);
  if (mapped && mapped.target.type !== "waypoints" && version && !isEarlierJavaRelease(version, "26.3")) {
    const current = state.host?.gameRule?.(mapped.target.name);
    if (current !== undefined && Number(current) === Number(mapped.value)) return { success: false, error: "the game rule already has this value" };
  }
  return { success: true, result };
}

/** Whether the line reads a game rule from the world, which earlier commands of a chain may have changed. */
export const isGameRuleQuery = (command: Command): boolean => command.name === "gamerule" && command.nodes.length === 1;

type Runtime = { query: string } | { keep: string; value: number; warnings: string[] } | { accepted: number; warnings: string[] };

function read(ir: CommandIR): Runtime | undefined {
  const command = ir.command;
  const name = command?.name === "gamerule" ? command.nodes[0] : undefined;
  const known = name && gameRuleByJavaName(name.name);
  const rule = known?.rule;
  if (!command || !rule) return;
  if (isGameRuleQuery(command)) {
    if (rule.kept) return { query: known.id };
    // The Script API has no property for playerWaypoints, and BE cannot query it by name.
    return rule.bedrock && rule.bedrock.type !== "waypoints" ? { query: rule.bedrock.name } : undefined;
  }
  const result = gameRuleSettingResult(command);
  const unsupported = unsupportedGameRuleEffect(rule, gameRuleValue(command.nodes[1]));
  if (rule.kept) return result === undefined ? undefined
    : { keep: known.id, value: result, warnings: result < BEDROCK_BLOCK_LIMIT ? [`BE のコマンドブロックに残る fill・clone には、${BEDROCK_BLOCK_LIMIT} より小さい上限が効かない`] : [] };
  if (result === undefined || !unsupported || unsupported.effect === "action") return;
  return { accepted: result, warnings: unsupported.effect === "same" ? [] : [acceptedGameRule(unsupported.reason)] };
}

/**
 * `gamerule <rule>` queries, and settings of rules without a BE counterpart that do not affect progress (#898).
 * Java runs such a setting successfully, so failing it would also break a conditional block or a store after it.
 * Settings with a BE counterpart are delegated; the others stay unsupported and are reported.
 */
export const gameRuleRuntime = {
  assess(input: CapabilityInput): CapabilityResult {
    const runtime = input.status === "parsed" ? read(input.ir) : undefined;
    return { status: runtime ? "runtime" : "unsupported", reason: "game rule", warnings: runtime && "warnings" in runtime ? runtime.warnings : [], requiredContext: [] };
  },
  execute(state: RuntimeState, ir: CommandIR): ExecutionResult {
    const runtime = read(ir);
    if (!runtime) return { success: false, error: "not a runtime game rule command" };
    if ("accepted" in runtime) return { success: true, result: runtime.accepted };
    if ("keep" in runtime) {
      const host = state.host, version = irGrammarVersion(ir);
      if (!host?.keepGameRule) return { success: false, error: "game rule host is unavailable" };
      if (version && !isEarlierJavaRelease(version, "26.3") && host.gameRule?.(runtime.keep) === runtime.value) {
        return { success: false, error: "the game rule already has this value" };
      }
      host.keepGameRule(runtime.keep, runtime.value);
      return { success: true, result: runtime.value };
    }
    const value = state.host?.gameRule?.(runtime.query);
    return value === undefined ? { success: false, error: "game rule host is unavailable" } : { success: true, result: Number(value) };
  },
};
