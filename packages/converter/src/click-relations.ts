// Data pack lines whose `execute on target|attacker` may meet an entity other than an interaction (#1064).
import { clickRelationError, followExecutor, functionExecutors, type ExecutorEntry, type RuntimeState } from "@je2be/core";
import type { Diagnostic } from "./datapacks.ts";

/** Where the definition of each function that Java uses comes from. */
export type FunctionSites = ReadonlyMap<string, {pack: string; path: string}>;

/** The search below on serialized lines, where JSON escapes control characters (#936). */
const mayNameRelation = (serialized: string): boolean => /on(?:\s|\\[tnrf]|\\u000b)+(?:target|attacker)/.test(serialized);

/**
 * Follow the executor from every call the world makes and report the lines that stay open. `roots` are the world's
 * commands, or undefined when they could not be read.
 */
export function clickRelationDiagnostics(state: RuntimeState, sites: FunctionSites, roots: () => readonly ExecutorEntry[] | undefined): Diagnostic[] {
  const named = [...new Set([...state.functions.search(mayNameRelation)].flatMap(([id, line]) => /\bon\s+(?:target|attacker)\b/.test(line.source) ? [id] : []))];
  if (!named.length) return [];
  const executors = functionExecutors(state, roots());
  return named.flatMap(id => {
    const stored = state.functions.read(id);
    const site = sites.get(id);
    if (!stored?.ok || !site) return [];
    return stored.lines.flatMap((line, index): Diagnostic[] => {
      const [open] = followExecutor(line, executors.get(id)!).sites;
      return open ? [{pack: site.pack, path: `${site.path}:${stored.numbers?.[index] ?? index + 1}`, reason: `execute on ${open.relation} unsupported`, command: line.source, error: clickRelationError(open.relation)}] : [];
    });
  });
}
