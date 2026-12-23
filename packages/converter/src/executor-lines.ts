// Data pack lines that only some executors can run: `execute on target|attacker` needs an interaction (#1064), and
// `NoAI` a mob that Bedrock can stop (#1179, #1295).
import { executorKinds, executorRejections, followExecutor, functionExecutors, type CommandIR, type ExecutorEntry, type RuntimeState } from "@je2be/core";
import { lineRejectionReasons } from "./datapack-diagnostics.ts";
import type { Diagnostic } from "./datapacks.ts";
import { stoppableTags, type TaggedEntity } from "./stoppable-tags.ts";

/** Where the definition of each function that Java uses comes from. */
export type FunctionSites = ReadonlyMap<string, {pack: string; path: string}>;

/** The search below on serialized lines, where JSON escapes control characters (#936). */
const mayNameRelation = (serialized: string): boolean => /on(?:\s|\\[tnrf]|\\u000b)+(?:target|attacker)/.test(serialized);
/** Bedrock finishes a delivery that a golem has begun, where Java stops it (#1136). */
const golemStop = "NoAI: a copper golem stopped in front of the chest it delivers to still delivers on Bedrock";
/** Whether the line sets `NoAI` of an entity, which the caller knows to be one Bedrock can stop. */
function stopsGolem(ir: CommandIR): boolean {
  for (let line: CommandIR | undefined = ir; line; line = line.command?.run) {
    if (line.context.some(step => step.kind === "store" && step.nodes[1]?.name === "entity" && /\bNoAI\b/.test(ir.source))) return true;
    const {command} = line;
    if (command?.name === "data" && command.nodes[1]?.name === "entity" && ["modify", "merge"].includes(command.nodes[0]?.name ?? "") && /\bNoAI\b/.test(line.source)) return true;
  }
  return false;
}
const mayNameNoAi = (serialized: string): boolean => serialized.includes("NoAI");

/**
 * Follow the executor from every call the world makes and report the lines that stay open. `roots` are the world's
 * commands, or undefined when they could not be read. `saved` are the entities of the world and its structures.
 */
export function executorDiagnostics(state: RuntimeState, sites: FunctionSites, roots: () => readonly ExecutorEntry[] | undefined, saved: () => Iterable<TaggedEntity> = () => []): Diagnostic[] {
  const relations = new Set([...state.functions.search(mayNameRelation)].flatMap(([id, line]) => /\bon\s+(?:target|attacker)\b/.test(line.source) ? [id] : []));
  const noAi = new Set([...state.functions.search(mayNameNoAi)].map(([id]) => id));
  const named = [...new Set([...relations, ...noAi])];
  if (!named.length) return [];
  const commands = roots();
  // Without the world's commands, any of them might give a tag to another entity.
  const tags = noAi.size && commands ? stoppableTags(state, commands.map(({ir}) => ir), saved) : undefined;
  const executors = functionExecutors(state, commands, tags);
  return named.flatMap(id => {
    const stored = state.functions.read(id);
    const site = sites.get(id);
    if (!stored?.ok || !site) return [];
    return stored.lines.flatMap((line, index) => {
      const at = {pack: site.pack, path: `${site.path}:${stored.numbers?.[index] ?? index + 1}`, command: line.source};
      const executor = executors.get(id)!, rejections = executorRejections(line, executor, tags);
      if (!rejections.length && noAi.has(id) && stopsGolem(line) && followExecutor(line, executor, tags).noAiTargets & executorKinds.copperGolem) {
        return [{...at, reason: "copper golem stop approximated", error: golemStop}];
      }
      return rejections.map(({kind, error}): Diagnostic => ({...at, reason: lineRejectionReasons[kind], error}));
    });
  });
}
