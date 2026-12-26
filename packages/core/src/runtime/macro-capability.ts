import type { ArgumentValue, NbtPathNode, SelectorArgument } from "../command/arguments.ts";
import { ARGUMENT_PARSERS } from "../command/arguments.ts";
import { irTextFormat, setIrTextFormat } from "../command/ir-codec.ts";
import { bindMacroArguments, type MacroArgument, type MacroTemplate } from "../command/macro-arguments.ts";
import { normalizeCommandIR } from "../command/normalize-command.ts";
import type { CommandIR } from "../command/parser.ts";
import { CommandSyntaxError, StringReader } from "../command/reader.ts";
import { rewriteRuntimeNative, type RuntimeBlockTable } from "../command/runtime-native.ts";
import { blockItemWarnings } from "../features/block_nbt/capability.ts";
import { prepareFallingBlocks } from "../features/entity/special-summon.ts";
import { itemCommandRejection } from "../features/item/command.ts";
import { lecternJavaVersion, lecternPlacement } from "../features/lectern/placement.ts";
import { lootCommandRejection } from "../features/loot/command.ts";
import { macroRecipes, type RecipeTable } from "../features/recipe/rewrite.ts";
import type { MappingLookup } from "../mappings/mappings.ts";
import { nbt, type NbtTag } from "../nbt/nbt.ts";
import { runtimeFamilies, terminalRoute } from "./command.ts";
import type { ExecutorKinds } from "./executor-kinds.ts";
import type { HostProfile } from "./host-profile.ts";
import { runtimeLineRejection, type LineRejection } from "./line-capability.ts";
import { equalNbt } from "./nbt-mutation.ts";

/*
 * Static judgement of macro lines (#808). The values of the holes are unknown, so a line is reported only when it
 * fails for every value we can stand in for them. Each hole argument gets stand-ins the runtime accepts most widely
 * (`@s`, a known dimension, a supported NBT path), and whatever a hole can change inside an argument is left out.
 * The same functions that judge the line at run time then judge these lines.
 */

/** Values tried in the holes of one argument. Pairs show which parts of the argument the holes can change. */
const pairs = [["1", "2"], ["x", "y"], ['"x"', '"y"'], ["@s", "@p"], ["true", "false"], ["{}", "{x:1}"], ["[]", "[0]"], ["=", "+="], ["0 0 0", "1 1 1"], ["0 0", "1 1"], ["x x", "y y"]] as const;
/** Texts are judged as a whole, so more kinds of values are tried (selectors, entity types, colors, flags). */
const textSamples = ["1", "x", "@s", "pig", "red", "true", '"x"', "{}", "[]"];
/** Lines with more combinations than this are not judged. */
const MAX_LINES = 256;

const self: ArgumentValue = {kind: "selector", selector: {variable: "s", arguments: []}};
const key = (name: string): NbtPathNode => ({kind: "key", key: name});
/** Paths that some NBT operation supports: an entity vector component to read and store, a removable entity field, and an item count in a container. */
const supportedPaths: NbtPathNode[][] = [[key("Pos"), {kind: "index", index: 0}], [key("CustomName")], [key("Items"), {kind: "index", index: 0}, key("count")]];

function read(argument: MacroArgument, sample: string, template: MacroTemplate): ArgumentValue | undefined {
  const reader = new StringReader(argument.parts.map(part => typeof part === "string" ? part : sample).join(""));
  try {
    const value = ARGUMENT_PARSERS[argument.parser]!(reader, argument.properties, template);
    return reader.canRead() ? undefined : value;
  } catch (error) {
    if (error instanceof CommandSyntaxError) return;
    throw error;
  }
}

/** The argument read with the first pair of samples that it accepts. */
function readPair(argument: MacroArgument, template: MacroTemplate): [ArgumentValue, ArgumentValue] | [] {
  for (const [first, second] of pairs) {
    const a = read(argument, first, template), b = read(argument, second, template);
    if (a && b) return [a, b];
  }
  return [];
}

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Map && b instanceof Map) return a.size === b.size && [...a].every(([name, value]) => b.has(name) && same(value, b.get(name)));
  if (a && b && typeof a === "object" && typeof b === "object") {
    const left = Object.entries(a), right = new Map(Object.entries(b));
    return left.length === right.size && left.every(([name, value]) => right.has(name) && same(value, right.get(name)));
  }
  return Object.is(a, b);
}

/** The path as sampled and its leading part outside the holes; a path that begins with a hole can name any field. */
function pathValues(a: ArgumentValue, b: ArgumentValue): ArgumentValue[] {
  if (a.kind !== "nbtPath" || b.kind !== "nbtPath") return [];
  const changed = a.path.findIndex((node, index) => !same(node, b.path[index]));
  const length = changed < 0 ? a.path.length : changed;
  return (length ? [a.path, a.path.slice(0, length)] : supportedPaths).map(path => ({kind: "nbtPath", path}));
}

/** Top-level entries no hole can change, and the names of entries whose value a hole can change. Names made by holes are left out. */
type StaticEntries = {fixed: [string, NbtTag][]; open: string[]};
function staticEntries(a: ArgumentValue | undefined, b: ArgumentValue | undefined): StaticEntries {
  const entries: StaticEntries = {fixed: [], open: []};
  if (a?.kind !== "nbt" || b?.kind !== "nbt" || a.value.type !== "compound" || b.value.type !== "compound") return entries;
  for (const [name, value] of a.value.value) {
    const other = b.value.value.get(name);
    if (!other) continue;
    if (equalNbt(value, other)) entries.fixed.push([name, value]);
    else entries.open.push(name);
  }
  return entries;
}
type Compounds = (entries: StaticEntries) => NbtTag[];
const compound = (entries: [string, NbtTag][]): NbtTag => ({type: "compound", value: new Map(entries)});
/** `data` judges a compound by its keys alone, so a key outside the holes counts whatever its value is. */
const byKey: Compounds = ({fixed, open}) => [compound([...fixed, ...open.map((name): [string, NbtTag] => [name, nbt.byte(1)])])];
/** Other commands also judge values, so an entry with a hole is left out. */
const fixedOnly: Compounds = ({fixed}) => [compound(fixed)];

/** A selector without what a hole can change: the argument, or the value of a key in `nbt=`, which is judged by its keys. */
function staticSelector(a: ArgumentValue, b: ArgumentValue): ArgumentValue {
  if (a.kind !== "selector" || b.kind !== "selector" || a.selector.variable !== b.selector.variable
    || a.selector.arguments.length !== b.selector.arguments.length) return self;
  const args = a.selector.arguments.flatMap((argument, index): SelectorArgument[] => {
    const other = b.selector.arguments[index]!;
    if (same(argument, other)) return [argument];
    if (argument.key === "nbt" && other.key === "nbt" && argument.value.kind === "nbt" && other.value.kind === "nbt") {
      const {fixed, open} = staticEntries(argument.value, other.value);
      return [{...argument, value: {kind: "nbt", value: compound([...fixed, ...open.map((name): [string, NbtTag] => [name, compound([])])])}}];
    }
    return argument.key === "limit" && other.key === "limit" ? [{key: "limit", negated: false, value: {kind: "number", value: 1}}] : [];
  });
  return {kind: "selector", selector: {variable: a.selector.variable, arguments: args}};
}

/** Stand-ins for one hole argument, or undefined when no sample reads as the argument. */
function standIns(argument: MacroArgument, template: MacroTemplate, compounds: Compounds): ArgumentValue[] | undefined {
  const whole = !argument.parts.some(part => typeof part === "string" && part !== "");
  if (argument.parser === "minecraft:dimension") return [{kind: "resource", id: "minecraft:overworld", tag: false}];
  if (argument.parser === "minecraft:entity" && whole) return [self];
  if (argument.parser === "minecraft:nbt_path" && whole) return supportedPaths.map(path => ({kind: "nbtPath", path}));
  if (argument.parser === "minecraft:component" || argument.parser === "minecraft:message") {
    const values = textSamples.flatMap(sample => read(argument, sample, template) ?? []);
    return values.length ? values : undefined;
  }
  const [a, b] = readPair(argument, template);
  if (argument.parser === "minecraft:nbt_compound_tag") return compounds(staticEntries(a, b)).map(value => ({kind: "nbt", value}));
  if (!a || !b) return;
  if (a.kind === "selector" || b.kind === "selector") return [staticSelector(a, b)];
  if (argument.parser === "minecraft:nbt_path") return pathValues(a, b);
  return same(a, b) ? [a] : [a, b];
}

/** The line with every combination of stand-ins, normalized like an instantiated line. Undefined when it cannot be judged. */
function standInLines(ir: CommandIR, compounds?: Compounds, recipes: RecipeTable = {}): CommandIR[] | undefined {
  const template = ir.macro;
  if (!template) return;
  let terminal = ir.command;
  while (terminal?.run) terminal = terminal.run.command;
  compounds ??= terminal?.name === "data" ? byKey : fixedOnly;
  let combinations: ArgumentValue[][] = [[]];
  // A hole can complete the ID of a converted pack recipe, which no sample guesses (#1043).
  const [recipe] = terminal?.name === "recipe" ? macroRecipes(template, recipes).converted : [];
  for (const argument of template.arguments) {
    const values = recipe !== undefined && ["minecraft:resource_key", "minecraft:resource_location"].includes(argument.parser)
      ? [{kind: "resource" as const, id: recipe, tag: false}] : standIns(argument, template, compounds);
    if (!values?.length || combinations.length * values.length > MAX_LINES) return;
    combinations = combinations.flatMap(head => values.map(value => [...head, value]));
  }
  const lines: CommandIR[] = [];
  for (const values of combinations) {
    const edits = new Map(template.arguments.map((argument, index) => [argument.start, {
      end: argument.end, value: values[index]!,
      text: argument.parts.map(part => typeof part === "string" ? part : `$(${part.key})`).join(""),
    }]));
    const normalized = normalizeCommandIR(bindMacroArguments(ir, edits), template.version);
    if (!normalized.ok) return;
    setIrTextFormat(normalized.ir, template.textFormat);
    lines.push(normalized.ir);
  }
  return lines;
}

const terminalOf = (ir: CommandIR): CommandIR => {
  let line = ir;
  while (line.command?.name === "return" && line.command.run) line = line.command.run;
  return line;
};

export type MacroLineRejection = {kind: LineRejection["kind"] | "itemCommand" | "lootCommand" | "native"; error: string};
export interface MacroLineOptions {
  mappings?: MappingLookup;
  /** The block rows shipped for this line's static blocks. Native delegation is judged only when given. */
  blocks?: RuntimeBlockTable;
  recipes?: RecipeTable;
  /** As in {@link runtimeLineRejection}. */
  executor?: ExecutorKinds | "unchecked";
}

function lineRejection(ir: CommandIR, profile: HostProfile, options: MacroLineOptions): MacroLineRejection | undefined {
  const {mappings, blocks, recipes, executor} = options;
  const rejection = runtimeLineRejection(ir, profile, {...(mappings ? {mappings} : {}), ...(executor === undefined ? {} : {executor}), textFormat: irTextFormat(ir)});
  if (rejection) return {kind: rejection.kind, error: rejection.error};
  const line = terminalOf(ir);
  const item = itemCommandRejection(line, mappings);
  if (item) return {kind: "itemCommand", error: item};
  const loot = lootCommandRejection(line);
  if (loot) return {kind: "lootCommand", error: loot};
  if (!blocks || !line.command || ["return", "function"].includes(line.command.name) || terminalRoute(line).kind !== "world") return;
  // An instantiated line is not in the table of delegated lines: only the runtime's own rewrite can delegate it (#452).
  const lectern = lecternPlacement(line.command);
  if (lectern && !("reason" in lectern)) return;
  const native = rewriteRuntimeNative(line.command, line.source, blocks, recipes);
  if (native.status === "invalid") return {kind: "native", error: native.message};
  if (native.status === "unsupported") return {kind: "native", error: native.issues.filter(issue => issue.severity === "unsupported").map(issue => issue.message).join("; ")};
}

/** Why a macro line fails at run time whatever values its holes take, or undefined when some value might run. */
export function macroLineRejection(ir: CommandIR, profile: HostProfile, options: MacroLineOptions = {}): MacroLineRejection | undefined {
  let first: MacroLineRejection | undefined;
  for (const line of standInLines(ir, undefined, options.recipes) ?? []) {
    const rejection = lineRejection(line, profile, options);
    if (!rejection) return;
    first ??= rejection;
  }
  return first;
}

/** Whether a hole can decide the top-level entry `name` of an NBT argument: its value, or whether the argument has it. */
function holeDecides(argument: MacroArgument, template: MacroTemplate, name: string): boolean {
  const [a, b] = readPair(argument, template);
  if (a?.kind !== "nbt" || b?.kind !== "nbt" || a.value.type !== "compound" || b.value.type !== "compound") return true;
  const {fixed, open} = staticEntries(a, b), left = a.value.value, right = b.value.value;
  if (fixed.some(([key]) => key === name)) return false;
  return open.includes(name) || left.size !== right.size || [...left.keys()].some(key => !right.has(key));
}

/**
 * Conversion only: attach to a macro `summon falling_block` the Bedrock state of the `BlockState` it names outside its
 * holes (#1584). Returns why the line fails when a hole decides the block: its state and structure are made by conversion.
 */
export function prepareMacroFallingBlocks(ir: CommandIR, ctx: Parameters<typeof prepareFallingBlocks>[1] | undefined): string | undefined {
  const template = ir.macro;
  let {command} = ir;
  while (command?.run) command = command.run.command;
  const type = command?.nodes[0]?.value;
  if (!template || command?.name !== "summon" || type?.kind !== "resource" || !/^(?:minecraft:)?falling_block$/.test(type.id)) return;
  const node = command.nodes.find(({value}) => value?.kind === "nbt"), hole = template.arguments.find(({start}) => start === node?.start);
  if (hole && holeDecides(hole, template, "BlockState")) {
    return `macro argument type ${hole.parser} is unsupported or requires an ID mapping: 落下ブロックの BlockState にマクロの値が入ると、BE のブロックを変換時に用意できない`;
  }
  // The template keeps the names of its own release; only the attached state is of the current one.
  if (!ctx || node?.value?.kind !== "nbt") return;
  const normalized = normalizeCommandIR(ir, template.version, ctx.blockDefaults);
  if (!normalized.ok) return;
  prepareFallingBlocks(normalized.ir, ctx, template.version);
  let current = normalized.ir.command;
  while (current?.run) current = current.run.command;
  const prepared = current?.nodes.find(({value}) => value?.kind === "nbt")?.value;
  if (prepared?.kind !== "nbt" || !prepared.fallingBlock) return;
  node.value.fallingBlock = prepared.fallingBlock;
  if (prepared.fallingJava) node.value.fallingJava = prepared.fallingJava;
}

/** Warnings every line shares. */
function sharedWarnings(lines: CommandIR[] | undefined): string[] {
  const [first = [], ...rest] = (lines ?? []).map(terminalOf).map(ir => [
    ...runtimeFamilies.flatMap(family => family.assess({status: "parsed", ir}).warnings), ...blockItemWarnings(ir),
  ]);
  return first.filter(warning => rest.every(warnings => warnings.includes(warning)));
}

/** What the runtime approximates in a macro `summon`, `scoreboard`, `bossbar`, `spectate`, `attribute`, `damage`, `give`, `item` or `data` line whatever values its holes take. */
export function macroLineWarnings(ir: CommandIR): string[] {
  const name = terminalOf(ir).command?.name;
  if (!["summon", "scoreboard", "bossbar", "spectate", "attribute", "damage", "give", "item", "data"].includes(name ?? "")) return [];
  const warnings = new Set(sharedWarnings(standInLines(ir)));
  if (name === "summon") {
    // A key outside the holes can be unsupported whatever its value is: try it alone with values of different types.
    const open = new Set<string>();
    standInLines(ir, entries => { entries.open.forEach(key => open.add(key)); return [compound([])]; });
    for (const key of open) {
      const values = [nbt.byte(1), nbt.string("x"), nbt.compound({})];
      for (const warning of sharedWarnings(standInLines(ir, () => values.map(value => compound([[key, value]]))))) warnings.add(warning);
    }
  }
  return [...warnings];
}
