import { lstatSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { CommandParser, blockItemValueRejection, testsComponents, lecternJavaVersion, lecternPlacement, lineJumps, type LineJumps, comparePackVersions, compileMacroTemplate, macroStaticBlocks, runtimeBlockTable, customDimensions, itemCommandRejection, lootCommandRejection, lootCommandTable, missingLootTable, readLootTable, type LootTable, macroLineRejection, macroLineWarnings, macroRecipes, type MacroLineRejection, setIrTextFormat, functionHostProfile, runtimeLineRejection, type LineRejection, normalizeCommandIR, prepareBlockPredicates, prepareItemBlocks, losesItemEffect, itemCommandWarnings, prepareClickText, prepareBlockPlacement, textCommandPlan, readAdvancementDefinition, readPackFormatRange, rewriteNativeCommand, runtimeFamilies, selectCommandGrammar, serializeCommandIR, toCommandIR, readPredicate, predicateProblems, predicateReferences, mergeFunctionTags, readFunctionTagEntry, resolveFunctionTags, type FunctionTagEntry, type Predicate, type AdvancementDefinition, type MappingLookup, type CommandIR, type BlockDefaults } from "@je2be/core";
import { loadBlockDefaults } from "./block-defaults.ts";
import { readFunctionLines } from "./mcfunction-lines.ts";
import { loadGrammarTree, loadJavaGrammars, parseCommandTree } from "./java-grammars.ts";
import { blocksJsonFor, overriddenGrammarVersion, type GrammarOverrides } from "./world-grammar.ts";
import { readJavaValidationContext } from "./validation-context.ts";
import { readDatapackDirectory, readDatapackZip } from "./zip.ts";
import { collectEntityTypeTags, entityTypeTagPath, readEntityTypeTag } from "./entity-type-tags.ts";

import { convertRecipes, type ConvertedRecipes, type RecipeSource } from "./recipes.ts";
import { loadVanillaRecipes } from "./vanilla-recipes.ts";
import type { LecternStructures } from "./lectern-structures.ts";
import { TemplateStructures, templatePath } from "./template-structures.ts";
import type { RewriteContext } from "@je2be/core";

/** Diagnostic reasons of lines the runtime rejects; the report maps each to a stable code (#624). */
export const lineRejectionReasons: Record<LineRejection["kind"], string> = {
  executeTarget: "execute on target unsupported",
  executeAttacker: "execute on attacker unsupported",
  dimension: "custom dimension unsupported",
  selectorNbt: "entity NBT selector unsupported",
  entityCondition: "entity NBT unsupported",
  entityStore: "entity NBT unsupported",
  entityNbt: "entity NBT unsupported",
  blockNbt: "block NBT unsupported",
  itemCondition: "item condition unsupported",
  selectorArgument: "selector argument unsupported",
  blockTag: "block tag condition unsupported",
  executeStep: "execute step unsupported",
  runtimeCommand: "runtime command unsupported",
};

/** The command a line runs after its `return run` frames. */
function terminalCommand(ir: CommandIR): CommandIR["command"] {
  let terminal = ir;
  while (terminal.command?.name === "return" && terminal.command.run) terminal = terminal.command.run;
  return terminal.command;
}

/** The same for macro lines, including terminals only the converter judges on other lines (#808). */
export const macroRejectionReasons: Record<MacroLineRejection["kind"], string> = {
  ...lineRejectionReasons, itemCommand: "item command unsupported", lootCommand: "loot command unsupported", native: "native rewrite unsupported",
};

/** The report reason for a difference that the runtime's assessment of a supported line returns. */
function approximationReason(command: string | undefined, warning: string): string {
  if (command === "summon") return "summon NBT approximated";
  if (command === "scoreboard") return "score display approximated";
  if (command === "gamerule") return "game rule without effect";
  return losesItemEffect(warning) ? "item effect lost" : "item appearance approximated";
}

/** Preserve pack order and tag definitions, including replace and optional references. */
export function collectDatapacks(world: string, rewrite?: {mappings: MappingLookup; blocksJson: string; overrides?: GrammarOverrides; lecterns?: LecternStructures; templates?: TemplateStructures}) {
  const context = readJavaValidationContext(world);
  const templates = rewrite && (rewrite.templates ?? new TemplateStructures(rewrite.mappings));
  const grammars = loadJavaGrammars();
  // An explicit --commands applies to every pack, read as the same version as the command blocks (#843).
  const explicitCommands = rewrite?.overrides?.commandsJson;
  const explicitVersion = explicitCommands ? overriddenGrammarVersion(grammars, context.dataVersion, explicitCommands) : undefined;
  const explicitTree = explicitCommands && explicitVersion ? parseCommandTree(readFileSync(explicitCommands, "utf8")) : undefined;
  const worldGrammar = grammars.find(grammar => grammar.dataVersion === context.dataVersion);
  const packs: { name: string; grammar?: string; functions: Record<string, string[]>; functionLines?: Record<string, LineJumps>; tags: Record<string, unknown>; advancements?: Record<string, AdvancementDefinition>; predicates?: Record<string, Predicate>; lootTables?: Record<string, LootTable> }[] = [];
  const entityTypePacks: {name: string; entityTypeTags: Record<string, unknown>}[] = [];
  const diagnostics: Diagnostic[] = [];
  const functionSites = new Map<string, {pack: string; path: string}>();
  const diagnoseDimensionConditions = (ir: CommandIR, pack: string, path: string, command: string) => {
    for (const id of customDimensions(ir).conditions) diagnostics.push({pack, path, reason: "custom dimension condition never matches", command, error: id});
  };
  const predicateSites: {pack: string; path: string; id: string}[] = [];
  /** Where a loot table is named: by a `loot` line, or by an entry of another table. */
  const lootSites: {pack: string; path: string; id: string; command?: string; /** A `data … LootTable` line (#1032). */ block?: boolean}[] = [];
  const omitted = new Set<string>();
  /** The adopted definition of each recipe: a higher pack replaces it or removes it with a filter (#1043). */
  const recipeSources = new Map<string, RecipeSource>();
  const itemTags = new Set<string>();
  /** Macro `recipe` lines wait for the recipes of every pack. */
  const recipeLines: ((recipes: ConvertedRecipes["known"]) => void)[] = [];
  const nativeCommands = new Map<string, string | null>();
  /** Every function line offered for delegation, in reading order. `reason` is set when this site's own rewrite failed. */
  const nativeSites: { line: string; pack: string; path: string; start: number; end: number; reason?: string; error?: string; warnings: string[] }[] = [];
  const candidates = new Map<string, Map<string, string | null>>();
  const pendingNative: {pack: string; context: RewriteContext & {sourceVersion: string}; sites: {line: string; path: string; start: number; end: number}[]}[] = [];
  /**
   * Block IDs named outside macro holes; their rows ship with the runtime (#692). Each keeps the default states
   * of its pack's version (#843); without a world DataVersion the versions can differ and the later pack wins.
   */
  const macroBlocks = new Map<string, BlockDefaults>();
  /** Whether the top-most definition of each function converted. Java uses only that definition (#630). */
  const functionStatus = new Map<string, boolean>();
  /** Tag file of each pack, for diagnostics. */
  const tagPaths = new Map<string, Map<string, string>>();
  for (const entry of context.packOrder) if ("builtin" in entry && entry.builtin !== "vanilla") diagnostics.push({ pack: entry.builtin, path: "", reason: "builtin pack not bundled" });
  for (const path of context.datapacks) {
    const name = basename(path);
    const entries = lstatSync(path).isDirectory() ? readDatapackDirectory(path) : readDatapackZip(path);
    let metadata: unknown;
    try { metadata = JSON.parse(entries.get("pack.mcmeta")?.toString("utf8") ?? ""); } catch { metadata = undefined; }
    if (metadata && typeof metadata === "object" && "filter" in metadata) {
      const filter = metadata.filter as { block?: unknown } | null;
      if (Array.isArray(filter?.block) && filter.block.length > 0) {
        diagnostics.push({
          pack: name, path: "pack.mcmeta", reason: "pack filter unsupported",
          error: `遮断ルール ${JSON.stringify(filter.block)}`,
        });
        for (const [id, {file}] of recipeSources) if (filter.block.some(rule => blocksResource(rule, id.split(":")[0]!, file))) recipeSources.delete(id);
      }
    }
    if (metadata && typeof metadata === "object" && "overlays" in metadata) {
      const overlays = metadata.overlays as { entries?: unknown } | undefined;
      const worldGrammar = selectCommandGrammar(grammars, context.dataVersion === undefined ? {} : { dataVersion: context.dataVersion });
      const definitions = overlays && Array.isArray(overlays.entries) ? overlays.entries : undefined;
      if (!worldGrammar.ok || !definitions) {
        omitted.add("overlays");
        diagnostics.push({ pack: name, path: "pack.mcmeta", reason: "overlay selection unavailable" });
      } else for (const definition of definitions) {
        if (!definition || typeof definition !== "object") { omitted.add("overlays"); diagnostics.push({ pack: name, path: "pack.mcmeta", reason: "invalid overlay" }); continue; }
        const overlay = definition as Record<string, unknown>;
        const directory = overlay.directory;
        const overlayRange = readPackFormatRange({ pack: { ...overlay, ...(overlay.formats === undefined ? {} : { supported_formats: overlay.formats }) } });
        if (typeof directory !== "string" || !/^[a-z0-9_.-]+$/.test(directory) || directory === "." || directory === ".." || !overlayRange) {
          omitted.add("overlays"); diagnostics.push({ pack: name, path: "pack.mcmeta", reason: "invalid overlay" }); continue;
        }
        const version: [number, number] = [worldGrammar.grammar.packFormat, worldGrammar.grammar.packMinor ?? 0];
        if (comparePackVersions(version, overlayRange.min) < 0 || comparePackVersions(version, overlayRange.max) > 0) continue;
        for (const [key, value] of [...entries]) if (key.startsWith(`${directory}/data/`)) entries.set(key.slice(directory.length + 1), value);
      }
    }
    // Java reads every enabled pack with the world's version, whatever its pack.mcmeta declares (#629).
    // The pack's own range is only a fallback for worlds without a DataVersion.
    const range = context.dataVersion === undefined ? readPackFormatRange(metadata) : undefined;
    const selection = selectCommandGrammar(grammars, context.dataVersion !== undefined ? { dataVersion: context.dataVersion } : range ? { packFormatRange: range } : {});
    const installed = selection.ok ? selection.grammar : undefined;
    const grammar = explicitCommands ? explicitVersion : installed;
    if (!grammar) {
      // Nothing in the pack can be read: one diagnostic stands for all of it (#772). The empty entries keep
      // the pack order that `packOrder` indexes.
      diagnostics.push({ pack: name, path: "pack.mcmeta", reason: context.dataVersion !== undefined || range ? selection.ok ? "" : selection.reason : "invalid pack format" });
      packs.push({ name, functions: {}, tags: {} });
      entityTypePacks.push({ name, entityTypeTags: {} });
      for (const key of entries.keys()) {
        if (templates && templatePath.test(key)) continue;
        const directory = /^data\/[^/]+\/(?!(?:functions?|predicates?|loot_tables?|advancements?|recipes?|tags\/(?:functions?|entity_types?))\/)([^/]+)\/./.exec(key)?.[1];
        if (directory) omitted.add(directory);
      }
      continue;
    }
    const parser = new CommandParser(explicitTree ?? loadGrammarTree(installed!), grammar);
    const nativeContext = rewrite ? {
      parser, sourceVersion: grammar.version, mappings: rewrite.mappings,
      blockDefaults: loadBlockDefaults(blocksJsonFor(grammar, rewrite.blocksJson, rewrite.overrides)),
      ...(templates && {placeTemplate: templates.rewrite}),
    } : undefined;
    const packNative: typeof pendingNative[number]["sites"] = [];
    if (nativeContext) pendingNative.push({pack: name, context: nativeContext, sites: packNative});
    const pack: typeof packs[number] = { name, grammar: grammar.version, functions: {}, tags: {} };
    const entityTypeTags: Record<string, unknown> = {};
    entityTypePacks.push({name, entityTypeTags});
    for (const [key, bytes] of [...entries].sort(([a], [b]) => a.localeCompare(b))) {
      const template = templates && templatePath.exec(key);
      if (templates && template) {
        const [, namespace, directory, resource] = template;
        const expected = (worldGrammar ?? installed ?? grammar).source.functionDirectory === "functions" ? "structures" : "structure";
        if (directory === expected) templates.register(`${namespace}:${resource}`, bytes, `${name}/${key}`);
        else omitted.add(directory!);
        continue;
      }
      const itemTag = /^data\/([a-z0-9_.-]+)\/tags\/items?\/([a-z0-9_./-]+)\.json$/.exec(key);
      if (itemTag) itemTags.add(`${itemTag[1]}:${itemTag[2]}`);
      const recipe = rewrite && /^data\/([a-z0-9_.-]+)\/((recipes?)\/([a-z0-9_./-]+)\.json)$/.exec(key);
      if (recipe) {
        const [, namespace, file, directory, path] = recipe;
        if (directory !== (grammar.source.functionDirectory === "functions" ? "recipes" : "recipe")) { omitted.add(directory!); continue; }
        let raw: unknown;
        try { raw = JSON.parse(bytes.toString("utf8")); } catch { /* the converter reports it */ }
        recipeSources.set(`${namespace}:${path}`, {pack: name, path: key, file: file!, version: grammar.version, raw});
        continue;
      }
      const entityTypeTag = entityTypeTagPath.exec(key);
      if (entityTypeTag) {
        const [, namespace, directory, path] = entityTypeTag;
        const expected = grammar.source.functionDirectory === "functions" ? "entity_types" : "entity_type";
        if (directory !== expected) { omitted.add(`tags/${directory}`); continue; }
        const id = `${namespace}:${path}`;
        try { entityTypeTags[id] = readEntityTypeTag(bytes, id); }
        catch (error) { diagnostics.push({pack: name, path: key, reason: "invalid entity type tag JSON", error: String(error)}); }
        continue;
      }
      const predicate = /^data\/([a-z0-9_.-]+)\/(predicates?)\/([a-z0-9_./-]+)\.json$/.exec(key);
      if (predicate) {
        const [, namespace, directory, path] = predicate;
        const expected = grammar.source.functionDirectory === "functions" ? "predicates" : "predicate";
        if (directory !== expected) { omitted.add(directory!); continue; }
        let raw: unknown;
        try { raw = JSON.parse(bytes.toString("utf8")); } catch { /* compiler diagnoses invalid JSON */ }
        const definition = readPredicate(raw, rewrite?.mappings, grammar.version);
        (pack.predicates ??= {})[`${namespace}:${path}`] = definition;
        for (const reason of predicateProblems(definition)) diagnostics.push({pack: name, path: key, reason: "predicate unsupported", error: reason});
        continue;
      }
      const lootTable = /^data\/([a-z0-9_.-]+)\/(loot_tables?)\/([a-z0-9_./-]+)\.json$/.exec(key);
      if (lootTable) {
        const [, namespace, directory, path] = lootTable;
        const expected = grammar.source.functionDirectory === "functions" ? "loot_tables" : "loot_table";
        if (directory !== expected) { omitted.add(directory!); continue; }
        let raw: unknown;
        try { raw = JSON.parse(bytes.toString("utf8")); } catch { /* the reader reports it */ }
        const reading = readLootTable(raw, rewrite?.mappings, grammar.version);
        if (reading.table) (pack.lootTables ??= {})[`${namespace}:${path}`] = reading.table;
        if (reading.problems.length) diagnostics.push({pack: name, path: key, reason: "loot table unsupported", error: reading.problems.join(" / ")});
        for (const error of reading.warnings) diagnostics.push({pack: name, path: key, reason: approximationReason(undefined, error), error});
        for (const id of reading.references) lootSites.push({pack: name, path: key, id});
        // The game itself uses tables of these names in Java, for blocks, mobs, fishing and chests.
        if (namespace === "minecraft") diagnostics.push({pack: name, path: key, reason: "vanilla loot table override limited"});
        continue;
      }
      const advancement = /^data\/([a-z0-9_.-]+)\/(advancements?)\/([a-z0-9_./-]+)\.json$/.exec(key);
      if (advancement) {
        const [, namespace, directory, path] = advancement;
        const expected = grammar.source.functionDirectory === "functions" ? "advancements" : "advancement";
        if (directory !== expected) { omitted.add(directory!); continue; }
        let data: unknown;
        try { data = JSON.parse(bytes.toString("utf8")); } catch { /* diagnosed below */ }
        const definition = readAdvancementDefinition(data, rewrite?.mappings, grammar.version);
        for (const [criterion, trigger] of Object.entries(definition?.triggers ?? {})) if ("reason" in trigger) {
          diagnostics.push({pack: name, path: key, reason: "advancement trigger unsupported", error: `${criterion}: ${trigger.reason}`});
        } else if (trigger.trigger === "inventory_changed") {
          diagnostics.push({pack: name, path: key, reason: "advancement trigger approximated", error: `${criterion}: equipment-only changes have no inventory event; armor and offhand are sampled on the next main-inventory change; player predicates are sampled at payload replay; two extra Java 26.3 slots are represented as empty`});
        } else if (trigger.trigger === "item_durability_changed") {
          diagnostics.push({pack: name, path: key, reason: "advancement trigger approximated", error: `${criterion}: only wear of the main-hand item by the player's own action is detected; armor and offhand wear has no Bedrock event`});
        } else if (trigger.trigger === "consume_item" && trigger.item?.items === undefined) {
          diagnostics.push({pack: name, path: key, reason: "advancement trigger approximated", error: `${criterion}: consume_item without item IDs detects supported vanilla consumables only; Java custom consumable components have no Bedrock equivalent`});
        }
        for (const [criterion, trigger] of Object.entries(definition?.triggers ?? {})) {
          if ("reason" in trigger || ![...(trigger.item ? [trigger.item] : []), ...trigger.items ?? []].some(testsComponents)) continue;
          diagnostics.push({pack: name, path: key, reason: "advancement item components approximated", error: `${criterion}: custom item data exists only on stacks the runtime created; Bedrock keeps it on unstackable items only`});
        }
        const rewards = data && typeof data === "object" && "rewards" in data ? data.rewards as {recipes?: unknown} | null : undefined;
        // Bedrock unlocks its own recipes by itself.
        const unlocks = (Array.isArray(rewards?.recipes) ? rewards.recipes : []).filter(one => typeof one === "string" && /^(?!minecraft:).*:/.test(one));
        if (unlocks.length) diagnostics.push({pack: name, path: key, reason: "advancement recipe reward unsupported", error: unlocks.join(", ")});
        if (definition) (pack.advancements ??= {})[`${namespace}:${path}`] = definition;
        else diagnostics.push({pack: name, path: key, reason: "invalid advancement definition"});
        continue;
      }
      const match = /^data\/([^/]+)\/(functions?|tags\/functions?)\/(.+)\.(mcfunction|json)$/.exec(key);
      if (match && ((match[2]!.startsWith("tags/") && match[4] === "json") || (!match[2]!.startsWith("tags/") && match[4] === "mcfunction"))) {
        if (match[2]!.replace("tags/", "") !== grammar.source.functionDirectory) { omitted.add(match[2]!); continue; }
        const id = `${match[1]}:${match[3]}`;
        if (match[2]!.startsWith("tags/")) {
          let tag: unknown;
          try { tag = JSON.parse(bytes.toString("utf8")); } catch { diagnostics.push({ pack: name, path: key, reason: "invalid tag JSON" }); continue; }
          // The runtime rejects malformed tags; ship only tags it can read.
          try { mergeFunctionTags(new Map(), {[id]: tag}); } catch (error) { diagnostics.push({ pack: name, path: key, reason: "invalid tag JSON", error: String(error) }); continue; }
          pack.tags[id] = tag;
          if (!tagPaths.has(name)) tagPaths.set(name, new Map());
          tagPaths.get(name)!.set(id, key);
        } else {
          const lines: string[] = [];
          const numbers: number[] = [];
          const lecterns: Parameters<LecternStructures["add"]>[0][] = [];
          const nativeLines: { line: string; path: string; start: number; end: number }[] = [];
          const source = readFunctionLines(bytes.toString("utf8"));
          let valid = source.ok;
          if (!source.ok) diagnostics.push({ pack: name, path: `${key}:${source.line}`, reason: source.reason });
          for (const { text: line, line: number, indent } of source.ok ? source.lines : []) {
            const index = number - 1;
            if (!line || line.startsWith("#")) continue;
            if (line.startsWith("$")) {
              const template = compileMacroTemplate(parser, line, grammar.version);
              if (template.ok) {
                const site = {pack: name, path: `${key}:${index + 1}`, command: line};
                const blocks = macroStaticBlocks(template.ir);
                diagnoseDimensionConditions(template.ir, site.pack, site.path, line);
                // Report only what fails for every value of the holes (#808).
                const judge = (recipes?: ConvertedRecipes["known"]) => macroLineRejection(template.ir, functionHostProfile, nativeContext
                  ? {executor: "unchecked", mappings: nativeContext.mappings, blocks: runtimeBlockTable(blocks, nativeContext.mappings, nativeContext.blockDefaults), ...(recipes && {recipes})} : {executor: "unchecked"});
                const recipeLine = terminalCommand(template.ir)?.name === "recipe";
                if (recipeLine) recipeLines.push(recipes => {
                  const rejected = judge(recipes), {unconverted} = macroRecipes(template.ir.macro!, recipes);
                  // Naming only unconverted recipes is the same problem as the one below.
                  if (rejected && !(unconverted.length && rejected.error.startsWith("recipe "))) diagnostics.push({...site, reason: macroRejectionReasons[rejected.kind], error: rejected.error});
                  if (unconverted.length) diagnostics.push({...site, reason: "native rewrite unsupported",
                    error: `recipe ${unconverted.join(", ")}: 定義を BE に変換できなかったレシピをマクロの値で指し得る`});
                });
                const rejection = recipeLine ? undefined : judge();
                const text = textCommandPlan(template.ir);
                const click = text?.profile.styles.has("click");
                if (click) {
                  // Holes elsewhere in the line, such as in an execute condition, leave the choices fixed (#910).
                  const filled = template.ir.macro?.arguments.some(argument => argument.start === text?.text.start);
                  const problems = filled ? ["クリック付きの文にマクロの値が入るため、選択肢を変換時に固定できない"] : nativeContext ? prepareClickText(template.ir, nativeContext) : [];
                  for (const error of problems) diagnostics.push({...site, reason: "click event unsupported", error});
                }
                if (rejection && !(click && rejection.kind === "native")) diagnostics.push({...site, reason: macroRejectionReasons[rejection.kind], error: rejection.error});
                else if (!rejection) for (const error of macroLineWarnings(template.ir)) {
                  diagnostics.push({...site, reason: approximationReason(terminalCommand(template.ir)?.name, error), error});
                }
                if (nativeContext) for (const id of blocks) macroBlocks.set(id, nativeContext.blockDefaults);
                lines.push(serializeCommandIR({ grammarVersion: grammar.version, textFormat: grammar.textFormat, ir: template.ir }));
                numbers.push(number);
              } else {
                diagnostics.push({ pack: name, path: `${key}:${index + 1}`, reason: template.reason, start: indent + template.start, end: indent + template.end, command: line });
                if (template.reason === "invalid macro placeholder") valid = false;
                else {
                  // Java loads a well-formed template even if its shape cannot be compiled ahead of time.
                  // Keep its source and line number for runtime diagnostics.
                  lines.push(serializeCommandIR({grammarVersion: grammar.version, textFormat: grammar.textFormat, ir: {source: line, context: []}}));
                  numbers.push(number);
                }
              }
              continue;
            }
            const parsed = parser.parse(line);
            // The shared parser skips trailing blanks; in functions they only come from a continuation
            // (`a \` then an empty line) and Java rejects them unless an argument consumed them (#623).
            if (parsed.ok && (parsed.nodes.at(-1)?.end ?? line.length) < line.length) {
              diagnostics.push({ pack: name, path: `${key}:${index + 1}`, reason: "command parse failed", command: line, error: `行末の空白はコマンドとして読めない（${(parsed.nodes.at(-1)?.end ?? 0) + 1}文字目）` });
              valid = false;
              continue;
            }
            if (!parsed.ok) { diagnostics.push({ pack: name, path: `${key}:${index + 1}`, reason: "command parse failed", command: line, error: `${parsed.error.message}（${parsed.error.position + 1}文字目）` }); valid = false; continue; }
            const normalized = normalizeCommandIR(toCommandIR(line, parsed.nodes), grammar.version);
            if (!normalized.ok) {
              const { reason, start, end } = normalized;
              diagnostics.push({ pack: name, path: `${key}:${index + 1}`, reason, start: indent + start, end: indent + end, command: line });
              valid = false;
              continue;
            }
            setIrTextFormat(normalized.ir, grammar.textFormat);
            if (nativeContext) for (const error of prepareClickText(normalized.ir, nativeContext)) diagnostics.push({pack: name, path: `${key}:${index + 1}`, reason: "click event unsupported", command: line, error});
            const sign = nativeContext && prepareBlockPlacement(normalized.ir, nativeContext);
            if (rewrite) {
              prepareBlockPredicates(normalized.ir, rewrite.mappings);
              prepareItemBlocks(normalized.ir, rewrite.mappings);
            }
            if (sign && "placement" in sign) {
              for (const warning of sign.warnings) diagnostics.push({
                pack: name, path: `${key}:${index + 1}`, reason: sign.kind === "sign" ? "sign text approximated" : "container NBT approximated", error: warning, command: line,
              });
            }
            lines.push(serializeCommandIR({ grammarVersion: grammar.version, textFormat: grammar.textFormat, ir: normalized.ir }));
            numbers.push(number);
            for (const id of predicateReferences(normalized.ir)) predicateSites.push({pack: name, path: `${key}:${index + 1}`, id});
            diagnoseDimensionConditions(normalized.ir, name, `${key}:${index + 1}`, line);
            // The same judgement as the runtime's, with the bundled function host's capabilities (#624). What executes the
            // line depends on its callers, so `execute on target|attacker` is judged later (click-relations.ts, #1064).
            const rejection = runtimeLineRejection(normalized.ir, functionHostProfile, {...(rewrite ? {mappings: rewrite.mappings} : {}), textFormat: grammar.textFormat, executor: "unchecked"});
            if (rejection) {
              diagnostics.push({pack: name, path: `${key}:${index + 1}`, reason: lineRejectionReasons[rejection.kind], command: line, error: rejection.error});
              continue;
            }
            const blockItems = rewrite && blockItemValueRejection(normalized.ir, rewrite.mappings);
            if (blockItems) {
              diagnostics.push({pack: name, path: `${key}:${index + 1}`, reason: lineRejectionReasons.blockNbt, command: line, error: blockItems});
              continue;
            }
            if (sign && "placement" in sign) continue;
            let terminal = normalized.ir;
            while (terminal.command?.name === "return" && terminal.command.run) terminal = terminal.command.run;
            const itemRejection = itemCommandRejection(terminal, rewrite?.mappings);
            if (itemRejection) {
              diagnostics.push({pack: name, path: `${key}:${index + 1}`, reason: "item command unsupported", command: line, error: itemRejection});
              continue;
            }
            const lootRejection = lootCommandRejection(terminal);
            if (lootRejection) {
              diagnostics.push({pack: name, path: `${key}:${index + 1}`, reason: "loot command unsupported", command: line, error: lootRejection});
              continue;
            }
            const loot = lootCommandTable(terminal);
            if (loot !== undefined) lootSites.push({pack: name, path: `${key}:${index + 1}`, id: loot, command: line, ...(terminal.command?.name === "data" && {block: true})});
            for (const error of itemCommandWarnings(terminal)) {
              diagnostics.push({pack: name, path: `${key}:${index + 1}`, reason: approximationReason("item", error), command: line, error});
            }
            if (["scoreboard", "summon", "gamerule"].includes(terminal.command?.name ?? "")) {
              const warnings = runtimeFamilies.flatMap(family => family.assess({status: "parsed", ir: terminal}).warnings);
              for (const error of warnings) diagnostics.push({pack: name, path: `${key}:${index + 1}`, reason: approximationReason(terminal.command?.name, error), command: line, error});
            }
            const lectern = lecternPlacement(terminal.command);
            if (rewrite?.lecterns && grammar.version === lecternJavaVersion && lectern && !("reason" in lectern)) {
              lecterns.push(lectern.book);
              continue;
            }
            if (nativeContext && terminal.command && !["function", "return"].includes(terminal.command.name)
              && !runtimeFamilies.some(family => family.assess({status: "parsed", ir: terminal}).status === "runtime")) {
              const nodes = terminal.command.nodes;
              nativeLines.push({ line, path: `${key}:${index + 1}`, start: indent + (nodes[0]?.start ?? 0), end: indent + (nodes.at(-1)?.end ?? line.length) });
            }
          }
          functionStatus.set(id, valid);
          if (valid) {
            pack.functions[id] = lines;
            functionSites.set(id, {pack: name, path: key});
            const jumps = lineJumps(numbers);
            if (jumps) (pack.functionLines ??= {})[id] = jumps;
            for (const book of lecterns) rewrite?.lecterns?.add(book);
            if (nativeContext) for (const site of nativeLines) packNative.push(site);
          }
        }
      } else if (key.startsWith("data/")) {
        const parts = key.split("/");
        if (parts.length >= 4) omitted.add(parts[2]!);
      }
    }
    packs.push(pack);
  }
  templates?.reportPackCollisions();
  const converted = rewrite && recipeSources.size ? convertRecipes(recipeSources, itemTags, rewrite.mappings, loadVanillaRecipes()) : undefined;
  for (const problem of converted?.problems ?? []) diagnostics.push(problem);
  for (const report of recipeLines) report(converted?.recipes.known ?? {});
  // Resolve native delegates after reading all packs, including references to a higher-priority pack.
  for (const {pack, context: nativeContext, sites} of pendingNative) {
    if (converted) nativeContext.recipes = converted.recipes.known;
    const rewritten = new Map<string, ReturnType<typeof rewriteNativeCommand>>();
    for (const site of sites) {
      const { line } = site;
      if (!rewritten.has(line)) rewritten.set(line, rewriteNativeCommand(line, nativeContext));
      const result = rewritten.get(line)!;
      const candidate = result.status === "rewritten" || result.status === "unchanged" ? result.command : null;
      const failure = result.status === "invalid" ? `${result.message}（${result.position + 1}文字目）`
        : result.status === "unsupported" ? result.issues.filter(issue => issue.severity === "unsupported").map(issue => issue.message).join("; ") || "unsupported" : undefined;
      // Differences that remain in a successful rewrite; reported only if the line ends up delegated (#835).
      const warnings = candidate === null || !("issues" in result) ? [] : result.issues.filter(issue => issue.severity === "warning").map(issue => issue.message);
      nativeSites.push({ ...site, pack, warnings, ...(failure === undefined ? {} : { reason: "native rewrite unsupported", error: failure }) });
      if (!candidates.has(line)) candidates.set(line, new Map());
      candidates.get(line)!.set(nativeContext.sourceVersion, candidate);
      // The runtime receives only the source line. Conflicting rewrites across grammar versions are ambiguous.
      nativeCommands.set(line, nativeCommands.has(line) && nativeCommands.get(line) !== candidate ? null : candidate);
    }
  }
  diagnostics.push(...settleFunctionTags(packs, functionStatus, tagPaths));
  const entityTypeTags = collectEntityTypeTags(context, worldGrammar, entityTypePacks, diagnostics);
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
  const nativeLines = { delegated: 0, undelegated: 0 };
  for (const site of nativeSites) {
    const { pack, path, start, end, line: command } = site;
    if (nativeCommands.get(site.line) !== null) {
      nativeLines.delegated++;
      for (const error of site.warnings) diagnostics.push({ pack, path, reason: "native rewrite changed", start, end, command, error });
      continue;
    }
    nativeLines.undelegated++;
    if (site.reason) diagnostics.push({ pack, path, reason: site.reason, start, end, command, ...(site.error ? { error: site.error } : {}) });
    else {
      const versions = [...candidates.get(command)!].map(([version, candidate]) => `${version}: ${candidate ?? "unsupported"}`).join("; ");
      diagnostics.push({ pack, path, reason: "native rewrite differs across grammar versions", start, end, command, error: versions });
    }
  }
  return {
    packs, templates, functionSites, ...(converted && {recipes: converted.recipes}),
    ...(entityTypeTags && {registryTags: {entity_type: entityTypeTags}}),
    nativeCommands: [...nativeCommands].filter((entry): entry is [string, string] => entry[1] !== null),
    ...(rewrite && macroBlocks.size ? { macroBlocks: runtimeBlockTable(macroBlocks.keys(), rewrite.mappings, id => macroBlocks.get(id)?.(id)) } : {}),
    report: { functions: packs.reduce((n, p) => n + Object.keys(p.functions).length, 0), omitted: [...omitted].sort(), nativeLines, diagnostics,
      ...(converted && {recipes: {converted: converted.recipes.files.map(([id]) => id), unsupported: converted.problems.filter(problem => problem.reason === "recipe unsupported").length}}) },
  };
}

/** Java removes a lower pack's resource when both patterns of a filter rule find a match; a missing pattern matches all. */
function blocksResource(rule: unknown, namespace: string, path: string): boolean {
  if (!rule || typeof rule !== "object") return false;
  const finds = (pattern: unknown, value: string) => {
    if (pattern === undefined) return true;
    try { return typeof pattern === "string" && new RegExp(pattern).test(value); } catch { return false; }
  };
  return finds("namespace" in rule ? rule.namespace : undefined, namespace) && finds("path" in rule ? rule.path : undefined, path);
}

export type Diagnostic = { pack: string; path: string; reason: string; start?: number; end?: number; command?: string; error?: string };

/**
 * Keep function tags from stopping the whole runtime (#630). Java loads a tag only when every required entry
 * is loaded, and other tags still load (`packages/bridge/src/function-tag-missing.java.json`).
 * - A function Java loads but the converter omitted: its tag entries become optional, so the tag runs the rest.
 * - A function or tag Java does not load either: the runtime skips the tag as Java does. Both are reported.
 */
function settleFunctionTags(packs: { name: string; functions: Record<string, string[]>; functionLines?: Record<string, unknown>; tags: Record<string, unknown> }[], status: ReadonlyMap<string, boolean>, paths: ReadonlyMap<string, ReadonlyMap<string, string>>): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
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
  catch (error) { return [...diagnostics, { pack: "", path: "", reason: "function tag cycle", error: String(error) }]; }
  for (const { id, missing } of skipped) {
    const pack = packs.findLast(p => id in p.tags)!;
    diagnostics.push({ pack: pack.name, path: paths.get(pack.name)?.get(id) ?? id, reason: "function tag not loaded",
      error: `Java と同じく、読み込まれない関数・タグを必須で参照するタグ #${id} を読み込まない: ${missing.join(", ")}` });
  }
  return diagnostics;
}
