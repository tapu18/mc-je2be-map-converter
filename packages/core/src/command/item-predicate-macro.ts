import type { MacroArgument } from "./macro-arguments.ts";
import { CommandSyntaxError, StringReader } from "./reader.ts";
import { parseSnbt, readSnbtCompound } from "./snbt.ts";

/** Require a fixed item ID and a single custom_data~ compound with fixed keys.
 * Each hole must fill one top-level value or sit inside a quoted top-level value.
 */
export function itemPredicateMacroProblem(parts: MacroArgument["parts"], values?: string[]): string | undefined {
  let sample = "";
  const holes: {position: number; value: string}[] = [];
  for (const part of parts) {
    if (typeof part === "string") sample += part;
    else {
      holes.push({position: sample.length, value: values?.[holes.length] ?? "x"});
      sample += "x";
    }
  }
  const bracket = sample.indexOf("[");
  const firstHole = holes[0]?.position ?? sample.length;
  if (firstHole < (bracket < 0 ? sample.length : bracket)) return "a dynamic item ID requires an ID mapping";
  const prefix = /^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+\[\s*(?:minecraft:)?custom_data\s*~\s*(?=\{)/.exec(sample);
  if (!prefix) return "only a fixed item ID with a single custom_data~ compound is supported";
  const reader = new StringReader(sample, prefix[0].length);
  const spans: {start: number; end: number}[] = [];
  try {
    readSnbtCompound(reader, undefined, (start, end) => spans.push({start, end}));
    reader.skipWhitespace();
    if (reader.remaining() !== "]") return "only a single custom_data~ compound is supported";
    for (const hole of holes) {
      const span = spans.find(({start, end}) => start <= hole.position && hole.position < end);
      const quote = span && sample[span.start];
      if (!span || (quote !== '"' && quote !== "'" && span.end - span.start !== 1)) {
        return "holes must fill a top-level custom_data value or be inside a quoted value";
      }
    }
    if (!values) return;
    // Read a substituted value on its own before reading the item predicate. A replacement such as
    // `1},!custom_data|custom_data~{id:2` must not introduce other tests or change fixed keys.
    for (const {start, end} of spans) {
      const inside = holes.filter(hole => start <= hole.position && hole.position < end);
      if (!inside.length) continue;
      let text = "", cursor = start;
      for (const {position, value} of inside) {
        text += sample.slice(cursor, position) + value;
        cursor = position + 1;
      }
      parseSnbt(text + sample.slice(cursor, end));
    }
  } catch (error) {
    if (!(error instanceof CommandSyntaxError)) throw error;
    return values ? "substitution must stay inside one custom_data value" : "cannot determine fixed custom_data value boundaries";
  }
}
