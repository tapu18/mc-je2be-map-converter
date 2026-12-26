import { countsFilledBlocks } from "../features/block/fill-count.ts";
import { gameRuleSettingResult } from "../features/game_rule/command.ts";
import type { CommandIR } from "./parser.ts";
import type { MacroArgument } from "./macro-arguments.ts";

type Command = NonNullable<CommandIR["command"]>;

/** Commands whose Java result is 1 whenever they succeed. */
const single = new Set(["say", "setblock", "setworldspawn", "summon"]);
/** Commands whose number the host works out itself (#1085, #1119, #1316), or that Bedrock reports like Java (#1043). */
const counted = (command: Command): boolean =>
  countsFilledBlocks(command) || ["clear", "recipe"].includes(command.name) || command.name === "effect" && command.nodes[0]?.name === "give";
/** Commands whose Java result is the number of targets. Bedrock reports 1 for any number. */
const perTarget = new Set(["tag", "tp", "teleport", "effect", "title", "tellraw", "spawnpoint"]);

/**
 * Whether the number a delegated command reports is Java's result (#1638). Bedrock itself returns only how often the
 * command succeeded. `holes` are the macro arguments of a template: a target that one of them decides may be several.
 */
export function delegatedResultKnown(command: Command, holes: readonly MacroArgument[] = []): boolean {
  if (gameRuleSettingResult(command) !== undefined || counted(command) || single.has(command.name)) return true;
  if (!perTarget.has(command.name) || command.nodes.some(node => node.kind === "literal" && node.name === "list")) return false;
  const targets = command.nodes.find(node => node.name === "targets");
  // Without targets the command acts on its executor.
  if (!targets) return true;
  if (holes.some(hole => hole.start < targets.end && hole.end > targets.start)) return false;
  const value = targets.value;
  if (value?.kind !== "selector") return value?.kind === "name";
  const {variable, arguments: filters} = value.selector;
  const limit = filters.find(filter => filter.key === "limit")?.value;
  return limit ? limit.kind === "number" && limit.value === 1 : ["s", "p", "n", "r"].includes(variable);
}

/** Whether an `execute store` before the terminal takes its result, not only whether it succeeded. */
export const storesResult = (command: Command, source: string): boolean => /\bstore result\b/.test(source.slice(0, command.nodes[0]?.start));
/** Why the runtime fails such a line instead of storing Bedrock's number. */
export const DELEGATED_RESULT = "BE に任せた命令の結果の値は得られないため、execute store result で使えない";
