import { mergeFunctionTags, missingLootTable, predicateProblems, readFunctionTagEntry, resolveFunctionTags, rewriteNativeCommand, type CommandIR, type FunctionTagEntry } from "@je2be/core";
import type { BlockTags } from "./block-tags.ts";
import type { DatapackCollection, NativeLine } from "./datapack-collection.ts";
import { blockTagReasons, lineRejectionReasons } from "./datapack-diagnostics.ts";
import type { ConvertedRecipes } from "./recipes.ts";

/** `reason` is set when this site's own rewrite failed. */
type NativeSite = NativeLine & { pack: string; reason?: string; error?: string; warnings: string[] };
export type NativeDelegation = {
  /** The BE command of each source line, or null when no single one fits every pack. */
  commands: Map<string, string | null>;
  sites: NativeSite[];
  /** The rewrite of each line by grammar version. */
  candidates: Map<string, Map<string, string | null>>;
};

/** Resolve native delegates after reading all packs, including references to a higher-priority pack. */
export function resolveNativeDelegation({ pendingNative }: DatapackCollection, blockTags: BlockTags, recipes: ConvertedRecipes["known"] | undefined): NativeDelegation {
  const commands: NativeDelegation["commands"] = new Map(), sites: NativeSite[] = [], candidates: NativeDelegation["candidates"] = new Map();
  for (const pending of pendingNative) {
    const { context } = pending;
    context.blockTags = blockTags;
    if (recipes) context.recipes = recipes;
    const rewritten = new Map<string, ReturnType<typeof rewriteNativeCommand>>();
    for (const site of pending.sites) {
      const { line } = site;
      if (!rewritten.has(line)) rewritten.set(line, rewriteNativeCommand(line, context));
      const result = rewritten.get(line)!;
      const candidate = result.status === "rewritten" || result.status === "unchanged" ? result.command : null;
      const failure = result.status === "invalid" ? `${result.message}（${result.position + 1}文字目）`
        : result.status === "unsupported" ? result.issues.filter(issue => issue.severity === "unsupported").map(issue => issue.message).join("; ") || "unsupported" : undefined;
      // Differences that remain in a successful rewrite; reported only if the line ends up delegated (#835).
      const warnings = candidate === null || !("issues" in result) ? [] : result.issues.filter(issue => issue.severity === "warning").map(issue => issue.message);
      sites.push({ ...site, pack: pending.pack, warnings, ...(failure === undefined ? {} : { reason: "native rewrite unsupported", error: failure }) });
      if (!candidates.has(line)) candidates.set(line, new Map());
      candidates.get(line)!.set(context.sourceVersion, candidate);
      // The runtime receives only the source line. Conflicting rewrites across grammar versions are ambiguous.
      commands.set(line, commands.has(line) && commands.get(line) !== candidate ? null : candidate);
    }
  }
  return { commands, sites, candidates };
}

/** Report each function line that BE cannot run, or runs differently, and count both. */
export function reportNativeDelegation({ commands, sites, candidates }: NativeDelegation, { diagnostics }: DatapackCollection): { delegated: number; undelegated: number } {
  const counts = { delegated: 0, undelegated: 0 };
  for (const site of sites) {
    const { pack, path, start, end, line: command } = site;
    if (commands.get(command) !== null) {
      counts.delegated++;
      for (const error of site.warnings) diagnostics.push({ pack, path, reason: "native rewrite changed", start, end, command, error });
      continue;
    }
    counts.undelegated++;
    if (site.reason) diagnostics.push({ pack, path, reason: site.reason, start, end, command, ...(site.error ? { error: site.error } : {}) });
    else {
      const versions = [...candidates.get(command)!].map(([version, candidate]) => `${version}: ${candidate ?? "unsupported"}`).join("; ");
      diagnostics.push({ pack, path, reason: "native rewrite differs across grammar versions", start, end, command, error: versions });
    }
  }
  return counts;
}

/** Block tags that the runtime cannot judge, by line (#1275). */
export function checkBlockTags(tags: BlockTags, { blockTagSites, diagnostics }: DatapackCollection): void {
  for (const { ir, ...site } of blockTagSites) {
    for (let line: CommandIR | undefined = ir; line; line = line.command?.run) {
      const rejection = tags.rejection(line);
      if (rejection) diagnostics.push({ ...site, reason: blockTagReasons.unsupported, error: rejection });
      else for (const error of tags.warnings(line)) diagnostics.push({ ...site, reason: blockTagReasons.ambiguous, error });
    }
  }
}

/** References between resources that resolve only once every pack is read. */
export function checkReferences({ packs, predicateSites, lootSites, diagnostics }: DatapackCollection): void {
  const definitions = new Map(packs.flatMap(pack => Object.entries(pack.predicates ?? {})));
  for (const [id, definition] of definitions) {
    const own = new Set(predicateProblems(definition));
    for (const reason of predicateProblems(definition, definitions, [id])) if (!own.has(reason)) {
      diagnostics.push({pack: packs.findLast(p => p.predicates?.[id])!.name, path: id, reason: "predicate unsupported", error: reason});
    }
  }
  for (const {pack, path, id} of predicateSites) if (!definitions.has(id)) {
    diagnostics.push({pack, path, reason: "predicate unsupported", error: `missing predicate ${id}`});
  }
  const lootTables = new Set(packs.flatMap(pack => Object.keys(pack.lootTables ?? {})));
  for (const {id, command, block, ...site} of lootSites) if (!lootTables.has(id)) {
    diagnostics.push({...site, reason: command === undefined ? "loot table unsupported" : block ? lineRejectionReasons.blockNbt : "loot command unsupported", error: missingLootTable(id), ...(command !== undefined && {command})});
  }
  for (const pack of packs) for (const [id, advancement] of Object.entries(pack.advancements ?? {})) {
    for (const [criterion, trigger] of Object.entries(advancement.triggers ?? {})) {
      if ("reason" in trigger) continue;
      for (const p of [trigger.player, trigger.entity]) if (p) {
        for (const reason of predicateProblems(p, definitions)) diagnostics.push({
          pack: pack.name, path: id, reason: "advancement trigger unsupported", error: `${criterion}: ${reason}`,
        });
      }
    }
  }
}

/** The functions the packs define but the converted packs lack. Java uses only the top-most definition of each. */
export function omittedFunctions({ packs, functionStatus, unreadFunctions }: DatapackCollection): Set<string> {
  const omitted = [...unreadFunctions, ...[...functionStatus].flatMap(([id, ok]) => ok ? [] : [id])];
  return new Set(omitted.filter(id => !packs.some(pack => Object.hasOwn(pack.functions, id))));
}

/**
 * Report calls whose line fails because the function is missing (#1379): one the packs never had, which fails the same
 * way in Java, or one the converter left out. Runs after `settleFunctionTags` removes the hidden definitions.
 */
export function checkFunctionCalls(collection: DatapackCollection): void {
  const { packs, functionCalls, functionSites, diagnostics } = collection;
  const defined = new Set(packs.flatMap(pack => Object.keys(pack.functions))), omitted = omittedFunctions(collection);
  for (const { caller, id, ...site } of functionCalls) {
    if (defined.has(id) || !defined.has(caller) || functionSites.get(caller)?.pack !== site.pack) continue;
    diagnostics.push({ ...site, reason: omitted.has(id) ? "called function omitted" : "called function missing", error: id });
  }
}

/**
 * Keep function tags from stopping the whole runtime (#630). Java loads a tag only when every required entry
 * is loaded, and other tags still load (`packages/bridge/src/function-tag-missing.java.json`).
 * - A function Java loads but the converter omitted: its tag entries become optional, so the tag runs the rest.
 * - A function or tag Java does not load either: the runtime skips the tag as Java does. Both are reported.
 */
export function settleFunctionTags({ packs, functionStatus: status, tagPaths: paths, diagnostics }: DatapackCollection): void {
  const omitted = new Set([...status].filter(([, ok]) => !ok).map(([id]) => id));
  // An earlier pack's copy must not stand in for the top-most definition that failed.
  for (const pack of packs) for (const id of omitted) { delete pack.functions[id]; delete pack.functionLines?.[id]; }
  const merged = new Map<string, FunctionTagEntry[]>();
  for (const pack of packs) {
    for (const [id, raw] of Object.entries(pack.tags)) {
      const tag = raw as { replace?: boolean; values: unknown[] };
      const dropped: string[] = [];
      const values = tag.values.map(value => {
        const entry = readFunctionTagEntry(value)!;
        if (!entry.required || entry.id.startsWith("#") || !omitted.has(entry.id)) return value;
        dropped.push(entry.id);
        return { id: entry.id, required: false };
      });
      if (dropped.length) {
        pack.tags[id] = { ...tag, values };
        diagnostics.push({ pack: pack.name, path: paths.get(pack.name)?.get(id) ?? id, reason: "function tag entry omitted",
          error: `変換から除外した関数をタグ #${id} から外した。Java では呼ばれるが、変換後はタグの残りだけを呼ぶ: ${dropped.join(", ")}` });
      }
    }
    mergeFunctionTags(merged, pack.tags);
  }
  const functions = new Set(packs.flatMap(pack => Object.keys(pack.functions)));
  let skipped: ReturnType<typeof resolveFunctionTags>["skipped"];
  try { skipped = resolveFunctionTags(merged, id => functions.has(id)).skipped; }
  catch (error) { diagnostics.push({ pack: "", path: "", reason: "function tag cycle", error: String(error) }); return; }
  for (const { id, missing } of skipped) {
    const pack = packs.findLast(p => id in p.tags)!;
    diagnostics.push({ pack: pack.name, path: paths.get(pack.name)?.get(id) ?? id, reason: "function tag not loaded",
      error: `Java と同じく、読み込まれない関数・タグを必須で参照するタグ #${id} を読み込まない: ${missing.join(", ")}` });
  }
}
