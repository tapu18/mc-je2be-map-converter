import {
  blockItemValueRejection, blockItemWarnings, entityItemValueRejection, equipmentReadWarnings, itemWriteReplaces, itemWriteWarnings, compileMacroTemplate, customDimensions, executeSummonWarnings, frameSelectorWarnings, functionHostProfile, isEarlierJavaRelease, isItemLoss, itemCommandRejection, itemCommandWarnings, lecternJavaVersion, lecternPlacement, lineJumps, lostStateWarnings, lootCommandRejection, lootCommandTable, macroLineRejection, macroLineWarnings, macroRecipes, macroStaticBlocks, normalizeCommandIR, predicateReferences, prepareBlockPlacement, prepareBlockPredicates, prepareClickText, prepareFallingBlocks, prepareItemBlocks, prepareMacroFallingBlocks, prepareMovingBlocks, runtimeBlockTable, runtimeFamilies, runtimeLineRejection, selectorNameWarnings, serializeCommandIR, setIrTextFormat, textCommandPlan, toCommandIR, unconvertedLine, wholeItemReadWarnings,
  type ArgumentValue, type CommandIR,
} from "@je2be/core";
import type { FunctionCall, NativeLine, PackReader } from "./datapack-collection.ts";
import { approximationReason, blockStateLost, lineRejectionReasons, macroRejectionReasons } from "./datapack-diagnostics.ts";
import type { LecternStructures } from "./lectern-structures.ts";
import { readFunctionLines, type FunctionLine } from "./mcfunction-lines.ts";
import type { ConvertedRecipes } from "./recipes.ts";

/** A function while its lines compile. Its side results count only if Java loads it. */
type FunctionDraft = {
  lines: string[];
  /** The source line number of each entry of `lines`. */
  numbers: number[];
  lecterns: Parameters<LecternStructures["add"]>[0][];
  nativeLines: NativeLine[];
  /** Functions named by its lines, tags aside. */
  calls: Omit<FunctionCall, "caller">[];
};
type LineSite = { pack: string; path: string; command: string };
type PreparedPlacement = ReturnType<typeof prepareBlockPlacement>;

/** The IR of the command a line runs after its `return run` frames. */
function terminalOf(ir: CommandIR): CommandIR {
  let terminal = ir;
  while (terminal.command?.name === "return" && terminal.command.run) terminal = terminal.command.run;
  return terminal;
}

/** The functions a line calls, schedules or tests, through `return run`. */
function calledFunctions(ir: CommandIR): Set<string> {
  const ids = new Set<string>();
  const add = (node: { value?: ArgumentValue } | undefined) => { if (node?.value?.kind === "resource" && !node.value.tag) ids.add(node.value.id); };
  for (let line: CommandIR | undefined = ir; line; line = line.command?.run) {
    for (const step of line.context) if ((step.kind === "if" || step.kind === "unless") && step.nodes[0]?.name === "function") add(step.nodes[1]);
    const { command } = line;
    if (command?.name === "function") add(command.nodes[0]);
    if (command?.name === "schedule" && command.nodes[0]?.name === "function") add(command.nodes[1]);
  }
  return ids;
}

/**
 * Java drops a function with any line it cannot read, so `false` from a line drops the whole function. A line that only
 * the converter cannot bring to the current version stays, and fails alone at run time (#1384).
 */
export function compileFunction(reader: PackReader, key: string, id: string, bytes: Buffer): void {
  const { name, pack, collection, rewrite } = reader;
  const draft: FunctionDraft = { lines: [], numbers: [], lecterns: [], nativeLines: [], calls: [] };
  // Java 1.20.2 added the continuation of a line and macros. Before it, a line with `$` is a command that Java cannot read (#1668).
  const modern = !isEarlierJavaRelease(reader.grammar.version, "1.20.2");
  const source = readFunctionLines(bytes.toString("utf8"), modern);
  let valid = source.ok;
  if (!source.ok) collection.diagnostics.push({ pack: name, path: `${key}:${source.line}`, reason: source.reason });
  for (const line of source.ok ? source.lines : []) {
    if (!line.text || line.text.startsWith("#")) continue;
    const site = { pack: name, path: `${key}:${line.line}`, command: line.text };
    const compile = modern && line.text.startsWith("$") ? compileMacroLine : compileLine;
    if (!compile(reader, draft, line, site)) valid = false;
  }
  collection.functionStatus.set(id, valid);
  if (!valid) return;
  pack.functions[id] = draft.lines;
  collection.functionSites.set(id, {pack: name, path: key});
  const jumps = lineJumps(draft.numbers);
  if (jumps) (pack.functionLines ??= {})[id] = jumps;
  for (const book of draft.lecterns) rewrite?.lecterns?.add(book);
  for (const call of draft.calls) collection.functionCalls.push({...call, caller: id});
  for (const native of draft.nativeLines) reader.nativeLines.push(native);
}

function addLine({ grammar }: PackReader, draft: FunctionDraft, ir: CommandIR, number: number): void {
  draft.lines.push(serializeCommandIR({ grammarVersion: grammar.version, textFormat: grammar.textFormat, ir }));
  draft.numbers.push(number);
}

function diagnoseDimensionConditions({ collection }: PackReader, ir: CommandIR, site: LineSite): void {
  for (const id of customDimensions(ir).conditions) collection.diagnostics.push({...site, reason: "custom dimension condition never matches", error: id});
}

function checkBlockConditions({ collection, rewrite }: PackReader, ir: CommandIR, site: LineSite): void {
  if (rewrite) for (const error of lostStateWarnings(ir, rewrite.mappings)) collection.diagnostics.push({...site, reason: blockStateLost, error});
  if (ir.source.includes("#") && /\bblock\b/.test(ir.source)) collection.blockTagSites.push({...site, ir});
}

/** What `execute summon` in a line that runs approximates (#963). */
function diagnoseSummons({ collection }: PackReader, ir: CommandIR, site: LineSite): void {
  for (const error of executeSummonWarnings(ir)) collection.diagnostics.push({...site, reason: approximationReason("summon", error), error});
}

function compileMacroLine(reader: PackReader, draft: FunctionDraft, { text, line: number, indent }: FunctionLine, site: LineSite): boolean {
  const { parser, grammar, collection, nativeContext } = reader;
  const template = compileMacroTemplate(parser, text, grammar.version);
  if (!template.ok) {
    collection.diagnostics.push({ ...site, reason: template.reason, start: indent + template.start, end: indent + template.end });
    if (template.reason === "invalid macro placeholder") return false;
    // Java loads a well-formed template even if its shape cannot be compiled ahead of time.
    // Keep its source and line number for runtime diagnostics.
    addLine(reader, draft, {source: text, context: []}, number);
    return true;
  }
  diagnoseDimensionConditions(reader, template.ir, site);
  const blocks = macroStaticBlocks(template.ir);
  const falling = prepareMacroFallingBlocks(template.ir, nativeContext);
  if (falling) collection.diagnostics.push({...site, reason: falling});
  judgeMacroLine(reader, template.ir, blocks, site);
  checkBlockConditions(reader, template.ir, site);
  if (nativeContext) for (const id of blocks) collection.macroBlocks.set(id, nativeContext.blockDefaults);
  addLine(reader, draft, template.ir, number);
  return true;
}

/** Report only what fails for every value of the holes (#808). */
function judgeMacroLine(reader: PackReader, ir: CommandIR, blocks: ReturnType<typeof macroStaticBlocks>, site: LineSite): void {
  const { collection: { diagnostics, recipeLines }, nativeContext } = reader;
  const judge = (recipes?: ConvertedRecipes["known"]) => macroLineRejection(ir, functionHostProfile, nativeContext
    ? {executor: "unchecked", mappings: nativeContext.mappings, blocks: runtimeBlockTable(blocks, nativeContext.mappings, nativeContext.blockDefaults), ...(recipes && {recipes})} : {executor: "unchecked"});
  const terminal = terminalOf(ir).command?.name;
  const recipeLine = terminal === "recipe";
  if (recipeLine) recipeLines.push(recipes => {
    const rejected = judge(recipes), {unconverted} = macroRecipes(ir.macro!, recipes);
    // Naming only unconverted recipes is the same problem as the one below.
    if (rejected && !(unconverted.length && rejected.error.startsWith("recipe "))) diagnostics.push({...site, reason: macroRejectionReasons[rejected.kind], error: rejected.error});
    if (unconverted.length) diagnostics.push({...site, reason: "native rewrite unsupported",
      error: `recipe ${unconverted.join(", ")}: 定義を BE に変換できなかったレシピをマクロの値で指し得る`});
  });
  const rejection = recipeLine ? undefined : judge();
  if (!rejection) diagnoseSummons(reader, ir, site);
  const text = textCommandPlan(ir);
  const click = text?.profile.styles.has("click");
  if (click) {
    // Holes elsewhere in the line, such as in an execute condition, leave the choices fixed (#910).
    const filled = ir.macro?.arguments.some(argument => argument.start === text?.text.start);
    const problems = filled ? ["クリック付きの文にマクロの値が入るため、選択肢を変換時に固定できない"] : nativeContext ? prepareClickText(ir, nativeContext) : [];
    for (const error of problems) diagnostics.push({...site, reason: "click event unsupported", error});
  }
  if (rejection && !(click && rejection.kind === "native")) diagnostics.push({...site, reason: macroRejectionReasons[rejection.kind], error: rejection.error});
  else if (!rejection) for (const error of macroLineWarnings(ir)) {
    diagnostics.push({...site, reason: approximationReason(terminal, error), error});
  }
  if (!rejection) diagnoseItemWrites(ir, site, diagnostics);
}

/** What a write into the stack of a dropped item (#1353) or a frame (#1417) does not keep or allow, and what a read of a whole item leaves out (#1497). */
function diagnoseItemWrites(ir: CommandIR, site: LineSite, diagnostics: PackReader["collection"]["diagnostics"]): void {
  for (const error of wholeItemReadWarnings(ir)) diagnostics.push({...site, reason: "dropped item NBT partial", error});
  for (const error of itemWriteWarnings(ir)) diagnostics.push({...site, reason: error === itemWriteReplaces ? "dropped item replaced" : "frame item type limited", error});
}

function compileLine(reader: PackReader, draft: FunctionDraft, line: FunctionLine, site: LineSite): boolean {
  const { grammar, nativeContext, collection: { diagnostics, predicateSites } } = reader;
  const parsed = parseLine(reader, line, site);
  if (!parsed) return false;
  const normalized = normalizeCommandIR(parsed, grammar.version, nativeContext?.blockDefaults);
  if (!normalized.ok) {
    const { reason, start, end } = normalized;
    diagnostics.push({...site, reason, start: line.indent + start, end: line.indent + end});
    addLine(reader, draft, unconvertedLine(parsed, grammar.version, nativeContext?.blockDefaults), line.line);
    return true;
  }
  const { ir } = normalized;
  setIrTextFormat(ir, grammar.textFormat);
  const placement = prepareLine(reader, ir, site);
  addLine(reader, draft, ir, line.line);
  for (const id of calledFunctions(ir)) draft.calls.push({...site, id});
  for (const id of predicateReferences(ir)) predicateSites.push({pack: site.pack, path: site.path, id});
  diagnoseDimensionConditions(reader, ir, site);
  const placed = placement !== undefined && "placement" in placement;
  const rejection = lineRejection(reader, ir, placed);
  if (rejection) diagnostics.push({...site, ...rejection});
  else {
    checkBlockConditions(reader, ir, site);
    diagnoseSummons(reader, ir, site);
    for (const error of equipmentReadWarnings(ir)) diagnostics.push({...site, reason: "entity equipment target unchecked", error});
    diagnoseItemWrites(ir, site, diagnostics);
    for (const error of selectorNameWarnings(ir)) diagnostics.push({...site, reason: "selector name unchecked", error});
    for (const error of frameSelectorWarnings(ir)) diagnostics.push({...site, reason: "selector frame unchecked", error});
    if (!placed) collectTerminal(reader, draft, terminalOf(ir), line, site);
  }
  return true;
}

/** The line in the version of its pack, or undefined if Java cannot read it. */
function parseLine({ parser, collection: { diagnostics } }: PackReader, { text }: FunctionLine, site: LineSite): CommandIR | undefined {
  const parsed = parser.parse(text);
  if (!parsed.ok) {
    diagnostics.push({...site, reason: "command parse failed", error: `${parsed.error.message}（${parsed.error.position + 1}文字目）`});
    return;
  }
  // The shared parser skips trailing blanks; in functions they only come from a continuation
  // (`a \` then an empty line) and Java rejects them unless an argument consumed them (#623).
  if ((parsed.nodes.at(-1)?.end ?? text.length) < text.length) {
    diagnostics.push({...site, reason: "command parse failed", error: `行末の空白はコマンドとして読めない（${(parsed.nodes.at(-1)?.end ?? 0) + 1}文字目）`});
    return;
  }
  return toCommandIR(text, parsed.nodes);
}

/** Resolve what the runtime needs from the mappings. Returns the sign or container the line places, if any. */
function prepareLine({ grammar, rewrite, nativeContext, collection: { diagnostics } }: PackReader, ir: CommandIR, site: LineSite): PreparedPlacement {
  if (nativeContext) for (const error of prepareClickText(ir, nativeContext)) diagnostics.push({...site, reason: "click event unsupported", error});
  const placement = nativeContext && prepareBlockPlacement(ir, nativeContext);
  if (rewrite) {
    prepareBlockPredicates(ir, rewrite.mappings);
    prepareItemBlocks(ir, rewrite.mappings);
    prepareMovingBlocks(ir, rewrite.mappings, grammar.version);
    if (nativeContext) prepareFallingBlocks(ir, nativeContext, grammar.version);
  }
  if (placement && "placement" in placement) for (const error of placement.warnings) {
    diagnostics.push({...site, reason: placement.kind === "sign" ? "sign text approximated" : isItemLoss(error) ? approximationReason("item", error) : "container NBT approximated", error});
  }
  return placement;
}

/** Why the runtime fails the line when it runs. The function keeps the line, as Java keeps one that fails (#353). */
function lineRejection({ rewrite, grammar }: PackReader, ir: CommandIR, placed: boolean): { reason: string; error: string } | undefined {
  // The same judgement as the runtime's, with the bundled function host's capabilities (#624). What executes the
  // line depends on its callers, so `execute on target|attacker` and `NoAI` are judged later (executor-lines.ts, #1064, #1179).
  const rejection = runtimeLineRejection(ir, functionHostProfile, {...(rewrite ? {mappings: rewrite.mappings} : {}), textFormat: grammar.textFormat, executor: "unchecked"});
  if (rejection) return {reason: lineRejectionReasons[rejection.kind], error: rejection.error};
  const blockItems = rewrite && blockItemValueRejection(ir, rewrite.mappings);
  if (blockItems) return {reason: lineRejectionReasons.blockNbt, error: blockItems};
  const entityItems = rewrite && entityItemValueRejection(ir, rewrite.mappings);
  if (entityItems) return {reason: lineRejectionReasons.entityNbt, error: entityItems};
  if (placed) return;
  const terminal = terminalOf(ir);
  const item = itemCommandRejection(terminal, rewrite?.mappings);
  if (item) return {reason: "item command unsupported", error: item};
  const loot = lootCommandRejection(terminal);
  if (loot) return {reason: "loot command unsupported", error: loot};
}

/** Differences of a supported terminal command, and what it needs from other packs, structures or BE. */
function collectTerminal({ rewrite, grammar, nativeContext, collection: { diagnostics, lootSites } }: PackReader, draft: FunctionDraft, terminal: CommandIR, { text, indent }: FunctionLine, site: LineSite): void {
  const { command } = terminal;
  const loot = lootCommandTable(terminal);
  if (loot !== undefined) lootSites.push({...site, id: loot, ...(command?.name === "data" && {block: true})});
  for (const error of [...itemCommandWarnings(terminal), ...blockItemWarnings(terminal)]) diagnostics.push({...site, reason: approximationReason("item", error), error});
  if (["scoreboard", "summon", "gamerule", "bossbar", "spectate", "attribute", "damage", "data"].includes(command?.name ?? "")) {
    const warnings = runtimeFamilies.flatMap(family => family.assess({status: "parsed", ir: terminal}).warnings)
      // `data` lines report only the mannequin approximations here; their other differences have their own checks (#1053).
      .filter(warning => command?.name !== "data" || warning.startsWith("mannequin "));
    for (const error of warnings) diagnostics.push({...site, reason: approximationReason(command?.name, error), error});
  }
  const lectern = lecternPlacement(command);
  if (rewrite?.lecterns && grammar.version === lecternJavaVersion && lectern && !("reason" in lectern)) {
    draft.lecterns.push(lectern.book);
    return;
  }
  if (nativeContext && command && !["function", "return"].includes(command.name)
    && !runtimeFamilies.some(family => family.assess({status: "parsed", ir: terminal}).status === "runtime")) {
    draft.nativeLines.push({ line: text, path: site.path, start: indent + (command.nodes[0]?.start ?? 0), end: indent + (command.nodes.at(-1)?.end ?? text.length) });
  }
}
