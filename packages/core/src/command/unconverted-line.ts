import { normalizeCommandIR } from "./normalize-command.ts";
import type { CommandIR, ParsedNode } from "./parser.ts";
import type { BlockDefaults } from "../java/world.ts";

const KIND = "unconverted";
/** What a later step can see of a line's outcome besides the line's own effects: a score or NBT it stores, or that it ends its function. */
export type LineOutcome = "store" | "return";

/** The commands a line runs one inside another, through `return run`. */
function* levels(ir: CommandIR): Generator<CommandIR> {
  for (let level: CommandIR | undefined = ir; level; level = level.command?.run) yield level;
}

/**
 * The line to keep for one Java reads but `normalizeCommandIR` rejects (#1384). Java loads the function with it, so the
 * function stays and the runtime fails only this line, at a step it does not know. `return run` levels before the
 * rejected part stay as they are: they end the function in Java whatever their command does.
 */
export function unconvertedLine(ir: CommandIR, sourceVersion: string, blockDefaults?: BlockDefaults, returned = false): CommandIR {
  const { source, command } = ir;
  if (command?.run) {
    const { run, ...frame } = command;
    const outer = normalizeCommandIR({ ...ir, command: frame }, sourceVersion, blockDefaults);
    if (outer.ok && outer.ir.command) return { ...outer.ir, command: { ...outer.ir.command, run: unconvertedLine(run, sourceVersion, blockDefaults, true) } };
  }
  const outcomes: LineOutcome[] = [];
  if ([...levels(ir)].some(level => level.context.some(step => step.kind === "store"))) outcomes.push("store");
  if (returned || command?.name === "return") outcomes.push("return");
  return { source, context: [{ kind: KIND, nodes: outcomes.map((name): ParsedNode => ({ kind: "literal", name, start: 0, end: source.length })) }] };
}

/** The outcomes that `unconvertedLine` left unknown at this level, or undefined for any other line. */
export function unconvertedOutcomes(ir: CommandIR): ReadonlySet<LineOutcome> | undefined {
  const step = ir.context[0];
  return step?.kind === KIND ? new Set(step.nodes.map(node => node.name as LineOutcome)) : undefined;
}
