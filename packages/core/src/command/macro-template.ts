import { isMacroKey, supportsMacroArgument, type MacroArgument, type MacroArgumentProperties } from "./macro-arguments.ts";
import { itemPredicateMacroProblem } from "./item-predicate-macro.ts";
import { normalizeCommandIR } from "./normalize-command.ts";
import { CommandParser, toCommandIR, type CommandIR, type ParsedArgumentGrammar, type ParsedNode } from "./parser.ts";

/** A successful probe is an example, not proof that all substitutions share its shape. */
export interface MacroProbe {
  nodes: ParsedNode[];
  holes: { name: string; start: number; end: number; argument: string; parser: string; offset: number }[];
}

/** Parse one concrete substitution while retaining each hole's original position.
 * This deliberately rejects holes crossing argument boundaries or landing in literals.
 * Arbitrary substitutions can change the grammar; callers must not treat a probe as a guarantee.
 */
export function probeMacroTemplate(parser: CommandParser, source: string, replacement: string): MacroProbe | undefined {
  if (!source.startsWith("$") || !replacement) return undefined;
  const holes = readHoles([...source.matchAll(/\$\(([^()]+)\)/g)]);
  if (!holes.length) return undefined;
  const {concrete, positions} = substituteHoles(source, holes, holes.map(() => replacement));
  const result = parser.parse(concrete);
  if (!result.ok) return undefined;
  const mapped: MacroProbe["holes"] = [];
  for (const {hole, start, end} of positions) {
    const node = result.nodes.find(n => n.kind === "argument" && n.start <= start && n.end >= end);
    if (!node?.parser) return undefined;
    mapped.push({ name: hole.key, start: hole.start, end: hole.end, argument: node.name, parser: node.parser, offset: start - node.start });
  }
  return { nodes: result.nodes, holes: mapped };
}

interface MacroHole {
  key: string;
  start: number;
  end: number;
}

function readHoles(matches: RegExpExecArray[]): MacroHole[] {
  return matches.map(match => ({key: match[1]!, start: match.index, end: match.index + match[0].length}));
}

function substituteHoles(source: string, holes: MacroHole[], replacements: readonly string[]) {
  let cursor = 1;
  let concrete = "";
  const positions = holes.map((hole, index) => {
    concrete += source.slice(cursor, hole.start);
    const start = concrete.length;
    concrete += replacements[index]!;
    cursor = hole.end;
    return {hole, start, end: concrete.length};
  });
  return {concrete: concrete + source.slice(cursor), positions};
}

function replaceSample(samples: readonly string[], index: number, sample: string): string[] {
  const next = [...samples];
  next[index] = sample;
  return next;
}

type MacroDiagnostic = { ok: false; reason: string; start: number; end: number };
type MacroCompilation = { ok: true; ir: CommandIR } | MacroDiagnostic;
type MacroCandidate = { ok: true; ir: CommandIR; shape: string };
type MacroProbeFailure = { position: number; crossing?: MacroDiagnostic };

const holePattern = /\$\(([^)]*)(\)|$)/g;

// A successful sample locates the argument boundaries. The grammar checks below constrain
// the paths we accept, and each replacement must be consumed by its own parser at runtime.
const samples = ["0", "1", "64", "true", "x", '"x"', "{}", "[]", "=", "0 0", "0 0 0", "x x", "x x x", "@s", "run say x"];
const singleTokenSamples = samples.filter(sample => !sample.includes(" "));
const coordinateParsers = new Set(["minecraft:block_pos", "minecraft:column_pos", "minecraft:vec3", "minecraft:vec2", "minecraft:rotation"]);

function macroProperties(source: Record<string, unknown> | undefined): MacroArgumentProperties {
  const properties: MacroArgumentProperties = {};
  for (const key of ["min", "max"] as const) {
    const bound = source?.[key];
    if (typeof bound === "number" || typeof bound === "bigint") properties[key] = bound;
  }
  for (const key of ["type", "amount"] as const) {
    const value = source?.[key];
    if (typeof value === "string") properties[key] = value;
  }
  return properties;
}

const crossesBoundary = "macro hole crosses an argument boundary";

/**
 * Bossbar, storage and attribute modifier IDs name objects the runtime keeps under their Java IDs, and BE's `recipe` takes the recipe ID as
 * it is (#896; a resource location before 1.21.2). Other resource locations and keys may need a mapping.
 */
function keepsResourceId(nodes: ParsedNode[], node: ParsedNode): boolean {
  const command = nodes[nodes.indexOf(node) - 3];
  if (command?.kind === "literal" && command.name === "recipe") return true;
  if (node.parser !== "minecraft:resource_location") return false;
  for (let index = nodes.indexOf(node) - 1; index >= 0; index--) {
    const previous = nodes[index]!;
    if (previous.kind !== "literal") return false;
    if (previous.name === "bossbar" || previous.name === "storage" || previous.name === "modifier") return true;
    if (!["add", "remove", "set", "get", "value"].includes(previous.name)) return false;
  }
  return false;
}

export function compileMacroTemplate(parser: CommandParser, source: string, version: string): MacroCompilation {
  const matches = [...source.matchAll(holePattern)];
  const holes = readHoles(matches);
  const issue = (reason: string, hole = holes[0]) =>
    ({ok: false as const, reason, start: hole?.start ?? 0, end: hole?.end ?? source.length});
  if (!source.startsWith("$") || !holes.length) return issue("invalid macro placeholder");
  const invalid = holes.find((hole, index) => !matches[index]![2] || !hole.key || !isMacroKey(hole.key));
  if (invalid) return issue("invalid macro placeholder", invalid);

  // A hole attached to a token (e.g. ~$(x), ^$(z), or tag.$(id)) does not
  // need a multi-word probe to find its argument.
  const choices = holes.map(({start, end}) =>
    (start === 1 || /\s/.test(source[start - 1]!)) && (end === source.length || /\s/.test(source[end]!))
      ? samples : singleTokenSamples);
  const compile = (replacements: readonly string[]): MacroCandidate | MacroDiagnostic | MacroProbeFailure => {
    const {concrete, positions} = substituteHoles(source, holes, replacements);
    const grammar = new Map<number, ParsedArgumentGrammar>();
    const parsed = parser.parse(concrete, grammar);
    if (!parsed.ok) {
      // Rank failures in source coordinates so a longer sample does not itself count as progress.
      let position = parsed.error.position + 1;
      for (const {hole, start, end} of positions) {
        if (parsed.error.position < start) break;
        if (parsed.error.position < end) { position = hole.start; break; }
        position += hole.end - hole.start - (end - start);
      }
      return {position};
    }

    const slots = new Map<ParsedNode, typeof positions>();
    for (const [index, position] of positions.entries()) {
      const node = parsed.nodes.find(node => node.start <= position.start && position.end <= node.end);
      if (!node) {
        const crossing = issue(crossesBoundary, position.hole);
        // A multi-word probe can spill into an optional argument. An expansion must
        // still fill exactly its own argument at runtime (#373).
        return replacements[index]!.includes(" ") ? {position: position.hole.start, crossing} : crossing;
      }
      if (node.kind === "literal") return issue("macro hole can change command shape", position.hole);
      const group = slots.get(node) ?? [];
      group.push(position);
      slots.set(node, group);
    }

    const ir = toCommandIR(concrete, parsed.nodes);
    let command = ir.command;
    while (command?.run) command = command.run.command;
    const args: MacroArgument[] = [];
    for (const [node, group] of slots) {
      const metadata = grammar.get(node.start)!;
      const firstHole = group[0]!.hole;
      if (!supportsMacroArgument(node.parser!) || (["minecraft:resource_location", "minecraft:resource_key"].includes(node.parser!) && !keepsResourceId(parsed.nodes, node))) {
        return issue(`macro argument type ${node.parser} is unsupported or requires an ID mapping`, firstHole);
      }
      // Arguments of the same type read the same text from any value, so the fixed rest of the line decides
      // between them as it did for the sample. Other types are checked against each value at runtime (#373).
      const alternatives = metadata.competingArguments.filter(other => other.parser !== node.parser).map(other => ({
        parser: other.parser, ...(other.properties && {properties: macroProperties(other.properties)}), continues: other.continues,
      }));
      // Literal precedence depends on the first word. When the hole can reach that word, the
      // runtime rejects a value whose first word is a competing literal (#373).
      const prefix = concrete.slice(node.start, group[0]!.start);
      const literals = prefix.includes(" ") ? [] : metadata.competingLiterals.filter(literal => literal.startsWith(prefix));

      const parts: MacroArgument["parts"] = [];
      let offset = node.start;
      for (const {start, end, hole} of group) {
        parts.push(concrete.slice(offset, start), {key: hole.key});
        offset = end;
      }
      parts.push(concrete.slice(offset, node.end));
      if (node.parser === "minecraft:item_predicate") {
        const reason = command?.name === "clear" && command.nodes.includes(node)
          ? itemPredicateMacroProblem(parts) : "item predicate holes are only supported in clear";
        if (reason) return issue(`macro argument type ${node.parser} is unsupported or requires an ID mapping: ${reason}`, firstHole);
      }
      args.push({
        start: node.start, end: node.end, parser: node.parser!, parts, properties: macroProperties(metadata.properties),
        ...(literals.length && {literals}), ...(alternatives.length && {alternatives}),
      });
    }
    const shape = JSON.stringify(parsed.nodes.map(node => [node.kind, node.name, node.parser, node.jump]));
    return {ok: true, shape, ir: {...ir, macro: {version, textFormat: parser.options.textFormat, arguments: args}}};
  };

  let result: MacroCandidate | undefined;
  let seed: readonly string[] | undefined;
  let crossing: MacroDiagnostic | undefined;
  const seen = new Set<string>();
  const pending: {replacements: readonly string[]; position: number}[] = [];
  const probe = (replacements: readonly string[]): MacroDiagnostic | undefined => {
    const fingerprint = JSON.stringify(replacements);
    if (seen.has(fingerprint)) return;
    seen.add(fingerprint);
    const candidate = compile(replacements);
    if ("position" in candidate) {
      crossing ??= candidate.crossing;
      if (!result) pending.push({replacements, position: candidate.position});
      return;
    }
    if (!candidate.ok) return candidate;
    if (result && result.shape !== candidate.shape) return issue("macro values produce different command shapes");
    if (result && JSON.stringify(result.ir.macro!.arguments.map(argument => argument.parts)) !==
        JSON.stringify(candidate.ir.macro!.arguments.map(argument => argument.parts))) {
      return issue("macro values produce different argument boundaries");
    }
    result ??= candidate;
    seed ??= replacements;
  };
  for (const sample of samples) {
    const diagnostic = probe(choices.map(options => options.includes(sample) ? sample : options[0]!));
    if (diagnostic) return diagnostic;
  }
  // For heterogeneous holes, prefer assignments that parsed farther, then vary one
  // hole near the failure. Bound the search: the full product grows exponentially.
  const searchLimit = 256;
  while (!seed && holes.length > 1 && pending.length && seen.size < searchLimit) {
    pending.sort((a, b) => b.position - a.position);
    const next = pending.shift()!;
    const nearby = holes.map((hole, index) => ({index, distance: Math.abs(hole.start - next.position)}))
      .sort((a, b) => a.distance - b.distance);
    for (const {index} of nearby) {
      for (const sample of choices[index]!) {
        const diagnostic = probe(replaceSample(next.replacements, index, sample));
        if (diagnostic) return diagnostic;
        if (seed || seen.size >= searchLimit) break;
      }
      if (seed || seen.size >= searchLimit) break;
    }
  }
  if (!seed || !result) return crossing ?? issue("cannot determine fixed command shape and argument boundaries for macro");
  // Check each hole against the other holes' known working values. Uniform probes
  // cannot detect shape changes that only one argument can trigger.
  const {positions} = substituteHoles(source, holes, seed);
  for (const [index, {start, end}] of positions.entries()) {
    const argument = result.ir.macro!.arguments.find(argument => argument.start <= start && end <= argument.end)!;
    // A partial coordinate probe must stay inside its component. A longer sample
    // can consume other components and shift the rest into an optional argument.
    const partialCoordinate = coordinateParsers.has(argument.parser) && (argument.start !== start || argument.end !== end);
    for (const sample of partialCoordinate ? singleTokenSamples : choices[index]!) {
      const diagnostic = probe(replaceSample(seed, index, sample));
      if (diagnostic) return diagnostic;
    }
  }
  const normalized = normalizeCommandIR(result.ir, version);
  if (!normalized.ok) return issue(normalized.reason);
  return {ok: true, ir: result.ir};
}
