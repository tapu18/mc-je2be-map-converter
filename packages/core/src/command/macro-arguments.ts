import type { NbtCompound, NbtTag } from "../nbt/nbt.ts";
import { equalNbt } from "../runtime/nbt-mutation.ts";
import { ARGUMENT_PARSERS, type ArgumentOptions, type ArgumentValue } from "./arguments.ts";
import { itemPredicateMacroProblem } from "./item-predicate-macro.ts";
import { normalizeCommandIR } from "./normalize-command.ts";
import type { CommandIR, ParsedNode } from "./parser.ts";
import { CommandSyntaxError, StringReader } from "./reader.ts";

export type MacroArgumentProperties = { type?: string; amount?: string; min?: number | bigint; max?: number | bigint };

/** An argument of another type that the grammar also tries at this position (`tp <destination>` / `tp <location>`). */
export interface MacroAlternative {
  parser: string;
  properties?: MacroArgumentProperties;
  /** Whether the alternative has children, so it could read only the value's first words. */
  continues: boolean;
}

export interface MacroArgument {
  start: number;
  end: number;
  parser: string;
  properties?: MacroArgumentProperties;
  parts: (string | { key: string })[];
  /** Literals that compete with this argument at its first word. A value whose first word is one changes the command shape. */
  literals?: string[];
  /**
   * Competing arguments of other types. A value that one of them can read whole, or read up to a space when it has
   * children, might make the grammar take that path instead (#373).
   */
  alternatives?: MacroAlternative[];
}

export interface MacroTemplate extends ArgumentOptions {
  version: string;
  arguments: MacroArgument[];
}

const supportedParsers = new Set([
  "brigadier:bool", "brigadier:integer", "brigadier:long", "brigadier:float", "brigadier:double", "brigadier:string",
  "minecraft:score_holder", "minecraft:objective", "minecraft:team", "minecraft:operation",
  "minecraft:block_pos", "minecraft:column_pos", "minecraft:vec3", "minecraft:vec2", "minecraft:rotation", "minecraft:angle",
  "minecraft:nbt_tag", "minecraft:nbt_compound_tag", "minecraft:nbt_path", "minecraft:component", "minecraft:message",
  "minecraft:int_range", "minecraft:float_range", "minecraft:time", "minecraft:function",
  // Selectors and names are evaluated like static lines; `type=` IDs are compared as Java IDs there too (#373).
  "minecraft:entity",
  // Dimension IDs are compared as Java IDs by the runtime's `execute in` (#373).
  "minecraft:dimension",
  // Only bossbar, storage, attribute modifier and recipe IDs; the template compiler checks the command (#373, #896, #961).
  "minecraft:resource_location", "minecraft:resource_key",
  // Only clear with a fixed item ID and holes in custom_data values (#1027).
  "minecraft:item_predicate",
]);

export function supportsMacroArgument(parser: string): boolean {
  return supportedParsers.has(parser);
}

export function isMacroKey(key: string): boolean {
  // Java checks each UTF-16 character with Character.isLetterOrDigit.
  return [...key].every(character => character.length === 1 && /^[\p{L}\p{Nd}_]$/u.test(character));
}

function quoteSnbt(value: string): string {
  const first = /["']/.exec(value)?.[0];
  const quote = first === '"' ? "'" : '"';
  return quote + value.replaceAll("\\", "\\\\").replaceAll(quote, "\\" + quote) + quote;
}

function compoundSnbt(tag: NbtTag): string {
  switch (tag.type) {
    case "compound": return "{" + [...tag.value].map(([key, value]) =>
      (/^[A-Za-z0-9._+-]+$/.test(key) ? key : quoteSnbt(key)) + ":" + compoundSnbt(value)).join(",") + "}";
    case "list": return "[" + tag.value.map(compoundSnbt).join(",") + "]";
    case "byteArray": return "[B;" + Array.from(tag.value, n => n + "B").join(",") + "]";
    case "intArray": return "[I;" + tag.value.join(",") + "]";
    case "longArray": return "[L;" + Array.from(tag.value, n => n + "L").join(",") + "]";
    case "string": return quoteSnbt(tag.value);
    case "byte": return tag.value + "b";
    case "short": return tag.value + "s";
    case "long": return tag.value + "L";
    case "float": return tag.value + "f";
    case "double": return tag.value + "d";
    case "int": return String(tag.value);
  }
}

/** Java formats top-level floating-point macro values without an exponent or type suffix. */
function macroDecimal(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  const [mantissa, exponent = "0"] = String(Math.abs(value)).split("e") as [string, string?];
  const [integer, fraction = ""] = mantissa.split(".") as [string, string?];
  const digits = integer + fraction;
  const point = integer.length + Number(exponent);
  const whole = point <= 0 ? "0" : digits.slice(0, point).padEnd(point, "0");
  const decimals = point < 0 ? "0".repeat(-point) + digits : digits.slice(point);
  const scale = 10n ** 15n;
  let units = BigInt(whole) * scale + BigInt(decimals.slice(0, 15).padEnd(15, "0"));
  const next = decimals[15];
  if (next && (next > "5" || (next === "5" && (/[1-9]/.test(decimals.slice(16)) || units % 2n === 1n)))) units++;
  const tail = (units % scale).toString().padStart(15, "0").replace(/0+$/, "");
  const sign = value < 0 || Object.is(value, -0) ? "-" : "";
  return sign + (units / scale) + (tail ? "." + tail : "");
}

function macroValue(tag: NbtTag): string {
  switch (tag.type) {
    case "float": return macroDecimal(Math.fround(tag.value));
    case "double": return macroDecimal(tag.value);
    case "string": return tag.value;
    case "byte": case "short": case "int": case "long": return String(tag.value);
    default: return compoundSnbt(tag);
  }
}

function readsAlternative(text: string, alternative: MacroAlternative, options: ArgumentOptions): boolean {
  const parse = ARGUMENT_PARSERS[alternative.parser];
  // An argument type the runtime cannot read could take any value.
  if (!parse) return true;
  const reader = new StringReader(text);
  try { parse(reader, alternative.properties, options); } catch (error) {
    if (error instanceof CommandSyntaxError) return false;
    throw error;
  }
  return !reader.canRead() || (alternative.continues && reader.peek() === " ");
}

/** Java rejects a selector that can name several entities where one score holder is expected, so the function does not run (#941). */
function namesSeveralHolders(argument: MacroArgument, value: ArgumentValue): boolean {
  if (argument.parser !== "minecraft:score_holder" || argument.properties?.amount !== "single" || value.kind !== "selector") return false;
  const limit = value.selector.arguments.find(entry => entry.key === "limit")?.value;
  return limit?.kind === "number" ? limit.value > 1 : value.selector.variable === "a" || value.selector.variable === "e";
}

export type MacroExpansion = { ok: true; ir: CommandIR } | { ok: false; reason: string };

/** The text and value that replace each hole argument, by the argument's start, in source order. */
export type MacroEdits = Map<number, { end: number; text: string; value: ArgumentValue }>;

/** A filled value keeps the Bedrock block that conversion attached to the template's while both name the same `BlockState` (#1584). */
function keepFallingBlock(template: ArgumentValue | undefined, value: ArgumentValue): ArgumentValue {
  if (template?.kind !== "nbt" || value.kind !== "nbt" || !template.fallingBlock) return value;
  const [from, to] = [template.value, value.value].map(tag => tag.type === "compound" ? tag.value.get("BlockState") : undefined);
  return from && to && equalNbt(from, to)
    ? {...value, fallingBlock: template.fallingBlock, ...(template.fallingJava && {fallingJava: template.fallingJava})} : value;
}

/** The template with its hole arguments replaced. Node offsets follow the new text. */
export function bindMacroArguments(ir: CommandIR, edits: MacroEdits): CommandIR {
  let source = "";
  let cursor = 0;
  for (const [start, edit] of edits) {
    source += ir.source.slice(cursor, start) + edit.text;
    cursor = edit.end;
  }
  source += ir.source.slice(cursor);
  const move = (position: number) => {
    let offset = 0;
    for (const [start, edit] of edits) {
      if (edit.end > position) break;
      offset += edit.text.length - (edit.end - start);
    }
    return position + offset;
  };
  const nodes = (list: ParsedNode[]) => list.map(node => {
    const edit = edits.get(node.start);
    return {...node, start: move(node.start), end: move(node.end), ...(edit && {value: keepFallingBlock(node.value, edit.value)})};
  });
  const bind = ({context, command}: CommandIR): CommandIR => ({
    source,
    context: context.map(step => ({...step, nodes: nodes(step.nodes)})),
    ...(command && {command: {...command, nodes: nodes(command.nodes), ...(command.run && {run: bind(command.run)})}}),
  });
  return bind(ir);
}

/** Read each changed argument in isolation. A value cannot spill into a neighboring node. */
export function expandMacro(ir: CommandIR, input: NbtCompound | undefined): MacroExpansion {
  const template = ir.macro;
  if (!template) return {ok: true, ir};
  const edits: MacroEdits = new Map();
  for (const argument of template.arguments) {
    let text = "";
    const itemValues: string[] | undefined = argument.parser === "minecraft:item_predicate" ? [] : undefined;
    for (const part of argument.parts) {
      if (typeof part === "string") { text += part; continue; }
      const tag = input?.value.get(part.key);
      if (!tag) return {ok: false, reason: `missing macro argument '${part.key}'`};
      const value = macroValue(tag);
      text += value;
      itemValues?.push(value);
    }
    if (itemValues) {
      const reason = itemPredicateMacroProblem(argument.parts, itemValues);
      if (reason) return {ok: false, reason: `invalid macro argument (${argument.parser}): ${reason}`};
    }
    const space = text.indexOf(" ");
    if (argument.literals?.includes(space < 0 ? text : text.slice(0, space))) {
      return {ok: false, reason: `macro value matches a literal and changes command shape (${argument.parser})`};
    }
    if (argument.alternatives?.some(alternative => readsAlternative(text, alternative, template))) {
      return {ok: false, reason: `macro value can be read as another argument and changes command shape (${argument.parser})`};
    }
    try {
      const reader = new StringReader(text);
      const value = ARGUMENT_PARSERS[argument.parser]!(reader, argument.properties, template);
      if (!text.trim() || reader.canRead()) {
        return {ok: false, reason: `macro value changes argument boundaries (${argument.parser})`};
      }
      if (namesSeveralHolders(argument, value)) {
        return {ok: false, reason: `invalid macro argument (${argument.parser}): only one score holder is allowed`};
      }
      edits.set(argument.start, {end: argument.end, text, value});
    } catch (error) {
      if (!(error instanceof CommandSyntaxError)) throw error;
      return {ok: false, reason: `invalid macro argument (${argument.parser}): ${error.message}`};
    }
  }
  const normalized = normalizeCommandIR(bindMacroArguments(ir, edits), template.version);
  return normalized.ok ? normalized : {ok: false, reason: normalized.reason};
}
