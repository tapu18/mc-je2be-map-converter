// Player-typed `/trigger` on BE (#724). BE has no player command with Java's grammar, so the runtime
// registers `/je2be:trigger <objective> [add|set] [value]` and runs the same IR as Java's `trigger`.
import type { CommandIR, ParsedNode } from "../../command/parser.ts";

/** The BE command a player types instead of Java's `/trigger`. */
export const bedrockTriggerCommand = "je2be:trigger";
export type TriggerOperation = "add" | "set";

/** Java's objective names use unquoted-string characters only. */
const objectiveName = /^[0-9A-Za-z_.+-]+$/;

/**
 * Build the IR that Java's parser produces for `trigger <objective> [add|set <value>]`.
 * Returns an error for inputs Java's parser rejects before the command runs.
 */
export function triggerInputIR(objective: string, operation?: TriggerOperation, value?: number): CommandIR | {error: string} {
  if (!objectiveName.test(objective)) return {error: `invalid objective name: ${objective}`};
  if ((operation === undefined) !== (value === undefined)) return {error: "add and set need a value"};
  if (value !== undefined && (!Number.isInteger(value) || value < -2147483648 || value > 2147483647)) return {error: `invalid integer: ${value}`};
  let source = `trigger ${objective}`;
  const nodes: ParsedNode[] = [{kind: "argument", name: "objective", parser: "minecraft:objective", start: 8, end: source.length, value: {kind: "word", value: objective}}];
  if (operation !== undefined && value !== undefined) {
    const start = source.length + 1;
    source += ` ${operation} ${value}`;
    nodes.push({kind: "literal", name: operation, start, end: start + operation.length});
    nodes.push({kind: "argument", name: "value", parser: "brigadier:integer", start: start + operation.length + 1, end: source.length, value: {kind: "number", value}});
  }
  return {source, context: [], command: {name: "trigger", nodes}};
}

/** The BE input for a Java `trigger` line (used in guidance and by the test drivers). Undefined for other commands. */
export function bedrockTriggerInput(javaCommand: string): string | undefined {
  const match = /^\/?trigger ([0-9A-Za-z_.+-]+)(?: (add|set) (-?\d+))?$/.exec(javaCommand.trim());
  if (!match) return undefined;
  return `${bedrockTriggerCommand} ${match[1]}${match[2] ? ` ${match[2]} ${match[3]}` : ""}`;
}
