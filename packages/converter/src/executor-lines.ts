// Data pack lines that only some executors can run: `execute on target|attacker` needs an interaction (#1064), and
// `NoAI` a copper golem (#1179).
import { executorRejections, functionExecutors, type ExecutorEntry, type RuntimeState } from "@je2be/core";
import { lineRejectionReasons } from "./datapack-diagnostics.ts";
import type { Diagnostic } from "./datapacks.ts";
import { copperGolemTags, type TaggedEntity } from "./golem-tags.ts";

/** Where the definition of each function that Java uses comes from. */
export type FunctionSites = ReadonlyMap<string, {pack: string; path: string}>;

/** The search below on serialized lines, where JSON escapes control characters (#936). */
const mayNameRelation = (serialized: string): boolean => /on(?:\s|\\[tnrf]|\\u000b)+(?:target|attacker)/.test(serialized);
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
  const golemTags = noAi.size && commands ? copperGolemTags(state, commands.map(({ir}) => ir), saved) : undefined;
  const executors = functionExecutors(state, commands, golemTags);
  return named.flatMap(id => {
    const stored = state.functions.read(id);
    const site = sites.get(id);
    if (!stored?.ok || !site) return [];
    return stored.lines.flatMap((line, index) => executorRejections(line, executors.get(id)!, golemTags).map(({kind, error}): Diagnostic =>
      ({pack: site.pack, path: `${site.path}:${stored.numbers?.[index] ?? index + 1}`, reason: lineRejectionReasons[kind], command: line.source, error})));
  });
}
