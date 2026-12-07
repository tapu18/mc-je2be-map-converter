import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import AdmZip from "adm-zip";
import { CommandParser, lecternJavaVersion, lecternPlacement, comparePackVersions, compileMacroTemplate, macroStaticBlocks, runtimeBlockTable, executeTargetRejection, entitySelectorNbtRejection, itemCommandRejection, itemConditionRejection, setIrTextFormat, normalizeCommandIR, prepareClickText, prepareSignPlacement, textCommandPlan, readAdvancementDefinition, readPackFormatRange, rewriteNativeCommand, runtimeFamilies, selectCommandGrammar, serializeCommandIR, toCommandIR, readPredicate, predicateProblems, predicateReferences, type Predicate, type AdvancementDefinition, type MappingLookup } from "@je2be/core";
import { loadBlockDefaults } from "./block-defaults.ts";
import { readFunctionLines } from "./mcfunction-lines.ts";
import { fixedJavaDataVersion, loadGrammarTree, loadJavaGrammars } from "./java-grammars.ts";
import { readJavaValidationContext } from "./validation-context.ts";

import type { LecternStructures } from "./lectern-structures.ts";

/** Preserve pack order and tag definitions, including replace and optional references. */
export function collectDatapacks(world: string, rewrite?: {mappings: MappingLookup; blocksJson: string; lecterns?: LecternStructures}) {
  const context = readJavaValidationContext(world);
  const grammars = loadJavaGrammars();
  const packs: { name: string; grammar?: string; functions: Record<string, string[]>; tags: Record<string, unknown>; advancements?: Record<string, AdvancementDefinition>; predicates?: Record<string, Predicate> }[] = [];
  const diagnostics: { pack: string; path: string; reason: string; start?: number; end?: number; command?: string; error?: string }[] = [];
  const predicateSites: {pack: string; path: string; id: string}[] = [];
  const omitted = new Set<string>();
  const nativeCommands = new Map<string, string | null>();
  /** Every function line offered for delegation, in reading order. `reason` is set when this site's own rewrite failed. */
  const nativeSites: { line: string; pack: string; path: string; start: number; end: number; reason?: string; error?: string }[] = [];
  const candidates = new Map<string, Map<string, string | null>>();
  /** Block IDs named outside macro holes; their rows ship with the runtime (#692). */
  const macroBlocks = new Set<string>();
  for (const entry of context.packOrder) if ("builtin" in entry && entry.builtin !== "vanilla") diagnostics.push({ pack: entry.builtin, path: "", reason: "builtin pack not bundled" });
  for (const path of context.datapacks) {
    const name = basename(path);
    const entries = new Map<string, Buffer>();
    if (lstatSync(path).isDirectory()) {
      const walk = (dir: string, prefix = "") => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const key = prefix + entry.name;
          if (entry.isSymbolicLink()) throw new Error(`datapack symlink: ${key}`);
          if (entry.isDirectory()) walk(join(dir, entry.name), key + "/");
          else if (entry.isFile()) entries.set(key, readFileSync(join(dir, entry.name)));
        }
      };
      walk(path);
    } else {
      for (const entry of new AdmZip(path).getEntries()) if (!entry.isDirectory) {
        if (entries.has(entry.entryName)) throw new Error(`duplicate datapack entry: ${entry.entryName}`);
        entries.set(entry.entryName, entry.getData());
      }
    }
    let metadata: unknown;
    try { metadata = JSON.parse(entries.get("pack.mcmeta")?.toString("utf8") ?? ""); } catch { metadata = undefined; }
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
    const grammar = selection.ok ? selection.grammar : undefined;
    if (!grammar) diagnostics.push({ pack: name, path: "pack.mcmeta", reason: context.dataVersion !== undefined || range ? selection.ok ? "" : selection.reason : "invalid pack format" });
    const parser = grammar ? new CommandParser(loadGrammarTree(grammar), grammar) : undefined;
    const nativeContext = rewrite && grammar && parser ? {
      parser, sourceVersion: grammar.version, mappings: rewrite.mappings,
      blockDefaults: loadBlockDefaults(grammar.dataVersion === fixedJavaDataVersion ? rewrite.blocksJson : join(dirname(grammar.commandsPath), "blocks.json")),
    } : undefined;
    const rewritten = new Map<string, ReturnType<typeof rewriteNativeCommand>>();
    const pack: typeof packs[number] = { name, ...(grammar ? { grammar: grammar.version } : {}), functions: {}, tags: {} };
    for (const [key, bytes] of [...entries].sort(([a], [b]) => a.localeCompare(b))) {
      const predicate = /^data\/([a-z0-9_.-]+)\/(predicates?)\/([a-z0-9_./-]+)\.json$/.exec(key);
      if (predicate) {
        const [, namespace, directory, path] = predicate;
        const expected = grammar?.source.functionDirectory === "functions" ? "predicates" : "predicate";
        if (grammar && directory !== expected) { omitted.add(directory!); continue; }
        let raw: unknown;
        try { raw = JSON.parse(bytes.toString("utf8")); } catch { /* compiler diagnoses invalid JSON */ }
        const definition = readPredicate(raw, rewrite?.mappings);
        (pack.predicates ??= {})[`${namespace}:${path}`] = definition;
        for (const reason of predicateProblems(definition)) diagnostics.push({pack: name, path: key, reason: "predicate unsupported", error: reason});
        continue;
      }
      const advancement = /^data\/([a-z0-9_.-]+)\/(advancements?)\/([a-z0-9_./-]+)\.json$/.exec(key);
      if (advancement) {
        const [, namespace, directory, path] = advancement;
        const expected = grammar?.source.functionDirectory === "functions" ? "advancements" : "advancement";
        if (grammar && directory !== expected) { omitted.add(directory!); continue; }
        let data: unknown;
        try { data = JSON.parse(bytes.toString("utf8")); } catch { /* diagnosed below */ }
        const definition = readAdvancementDefinition(data, rewrite?.mappings, grammar?.version);
        for (const [criterion, trigger] of Object.entries(definition?.triggers ?? {})) if ("reason" in trigger) {
          diagnostics.push({pack: name, path: key, reason: "advancement trigger unsupported", error: `${criterion}: ${trigger.reason}`});
        } else if (trigger.trigger === "inventory_changed") {
          diagnostics.push({pack: name, path: key, reason: "advancement trigger approximated", error: `${criterion}: equipment-only changes have no inventory event; armor and offhand are sampled on the next main-inventory change; player predicates are sampled at payload replay; two extra Java 26.3 slots are represented as empty`});
        }
        if (definition) (pack.advancements ??= {})[`${namespace}:${path}`] = definition;
        else diagnostics.push({pack: name, path: key, reason: "invalid advancement definition"});
        continue;
      }
      const match = /^data\/([^/]+)\/(functions?|tags\/functions?)\/(.+)\.(mcfunction|json)$/.exec(key);
      if (match && ((match[2]!.startsWith("tags/") && match[4] === "json") || (!match[2]!.startsWith("tags/") && match[4] === "mcfunction"))) {
        if (grammar && match[2]!.replace("tags/", "") !== grammar.source.functionDirectory) { omitted.add(match[2]!); continue; }
        const id = `${match[1]}:${match[3]}`;
        if (match[2]!.startsWith("tags/")) {
          try { pack.tags[id] = JSON.parse(bytes.toString("utf8")); } catch { diagnostics.push({ pack: name, path: key, reason: "invalid tag JSON" }); }
        } else if (parser && grammar) {
          const lines: string[] = [];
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
                if (textCommandPlan(template.ir)?.profile.styles.has("click")) diagnostics.push({pack: name, path: `${key}:${index + 1}`, reason: "click event unsupported", command: line, error: "マクロ内のクリック選択肢は変換時に固定できない"});
                const targetRejection = executeTargetRejection(template.ir);
                if (targetRejection) diagnostics.push({pack: name, path: `${key}:${index + 1}`, reason: "execute on target unsupported", command: line, error: targetRejection});
                const selectorRejection = entitySelectorNbtRejection(template.ir);
                if (selectorRejection) diagnostics.push({pack: name, path: `${key}:${index + 1}`, reason: "entity NBT selector unsupported", command: line, error: selectorRejection});
                for (const id of macroStaticBlocks(template.ir)) macroBlocks.add(id);
                lines.push(serializeCommandIR({ grammarVersion: grammar.version, textFormat: grammar.textFormat, ir: template.ir }));
              } else {
                diagnostics.push({ pack: name, path: `${key}:${index + 1}`, reason: template.reason, start: indent + template.start, end: indent + template.end, command: line });
                valid = false;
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
            const sign = nativeContext && prepareSignPlacement(normalized.ir, nativeContext);
            if (sign && "placement" in sign) {
              for (const warning of sign.warnings) diagnostics.push({
                pack: name, path: `${key}:${index + 1}`, reason: "sign text approximated", error: warning, command: line,
              });
            }
            lines.push(serializeCommandIR({ grammarVersion: grammar.version, textFormat: grammar.textFormat, ir: normalized.ir }));
            for (const id of predicateReferences(normalized.ir)) predicateSites.push({pack: name, path: `${key}:${index + 1}`, id});
            const targetRejection = executeTargetRejection(normalized.ir);
            if (targetRejection) {
              diagnostics.push({pack: name, path: `${key}:${index + 1}`, reason: "execute on target unsupported", command: line, error: targetRejection});
              continue;
            }
            const selectorRejection = entitySelectorNbtRejection(normalized.ir);
            if (selectorRejection) {
              diagnostics.push({pack: name, path: `${key}:${index + 1}`, reason: "entity NBT selector unsupported", command: line, error: selectorRejection});
              continue;
            }
            if (sign && "placement" in sign) continue;
            let terminal = normalized.ir;
            for (;;) {
              for (const step of terminal.context) {
                if ((step.kind === "if" || step.kind === "unless") && step.nodes[0]?.name === "items") {
                  const error = itemConditionRejection(step.nodes, rewrite?.mappings);
                  if (error) diagnostics.push({pack: name, path: `${key}:${index + 1}`, reason: "item condition unsupported", command: line, error});
                }
              }
              if (terminal.command?.name !== "return" || !terminal.command.run) break;
              terminal = terminal.command.run;
            }
            const itemRejection = itemCommandRejection(terminal, rewrite?.mappings);
            if (itemRejection) {
              diagnostics.push({pack: name, path: `${key}:${index + 1}`, reason: "item command unsupported", command: line, error: itemRejection});
              continue;
            }
            if (["scoreboard", "summon"].includes(terminal.command?.name ?? "")) {
              const warnings = runtimeFamilies.flatMap(family => family.assess({status: "parsed", ir: terminal}).warnings);
              for (const error of warnings) diagnostics.push({pack: name, path: `${key}:${index + 1}`, reason: terminal.command?.name === "summon" ? "summon NBT approximated" : "score display approximated", command: line, error});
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
          if (valid) {
            pack.functions[id] = lines;
            for (const book of lecterns) rewrite?.lecterns?.add(book);
            if (nativeContext) for (const site of nativeLines) {
              const { line } = site;
              if (!rewritten.has(line)) rewritten.set(line, rewriteNativeCommand(line, nativeContext));
              const result = rewritten.get(line)!;
              const candidate = result.status === "rewritten" || result.status === "unchanged" ? result.command : null;
              const failure = result.status === "invalid" ? `${result.message}（${result.position + 1}文字目）`
                : result.status === "unsupported" ? result.issues.filter(issue => issue.severity === "unsupported").map(issue => issue.message).join("; ") || "unsupported" : undefined;
              nativeSites.push({ ...site, pack: name, ...(failure === undefined ? {} : { reason: "native rewrite unsupported", error: failure }) });
              if (!candidates.has(line)) candidates.set(line, new Map());
              candidates.get(line)!.set(grammar.version, candidate);
              // The runtime receives only the source line. Conflicting rewrites across grammar versions are ambiguous.
              nativeCommands.set(line, nativeCommands.has(line) && nativeCommands.get(line) !== candidate ? null : candidate);
            }
          }
        } else diagnostics.push({ pack: name, path: key, reason: "grammar unavailable" });
      } else if (key.startsWith("data/")) {
        const parts = key.split("/");
        if (parts.length >= 4) omitted.add(parts[2]!);
      }
    }
    packs.push(pack);
  }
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
    if (nativeCommands.get(site.line) !== null) { nativeLines.delegated++; continue; }
    nativeLines.undelegated++;
    const { pack, path, start, end, line: command } = site;
    if (site.reason) diagnostics.push({ pack, path, reason: site.reason, start, end, command, ...(site.error ? { error: site.error } : {}) });
    else {
      const versions = [...candidates.get(command)!].map(([version, candidate]) => `${version}: ${candidate ?? "unsupported"}`).join("; ");
      diagnostics.push({ pack, path, reason: "native rewrite differs across grammar versions", start, end, command, error: versions });
    }
  }
  return {
    packs,
    nativeCommands: [...nativeCommands].filter((entry): entry is [string, string] => entry[1] !== null),
    ...(rewrite && macroBlocks.size ? { macroBlocks: runtimeBlockTable(macroBlocks, rewrite.mappings, loadBlockDefaults(rewrite.blocksJson)) } : {}),
    report: { functions: packs.reduce((n, p) => n + Object.keys(p.functions).length, 0), omitted: [...omitted].sort(), nativeLines, diagnostics },
  };
}
