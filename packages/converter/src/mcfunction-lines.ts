/** One logical line of a .mcfunction file after joining `\` continuations. */
export interface FunctionLine {
  /** Trimmed, joined text. May be empty or a comment; the caller decides what to skip. */
  text: string;
  /** 1-based physical line number where the logical line starts (Java reports load errors with this number). */
  line: number;
  /** Leading whitespace of the first physical line, so columns in `text` map back onto that line. */
  indent: number;
}

export type FunctionLines = { ok: true; lines: FunctionLine[] } | { ok: false; line: number; reason: string };

/** Java's String.trim(): strips code units up to U+0020, unlike JavaScript's Unicode-aware trim(). */
function javaTrim(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && text.charCodeAt(start) <= 0x20) start++;
  while (end > start && text.charCodeAt(end - 1) <= 0x20) end--;
  return text.slice(start, end);
}

/**
 * Split .mcfunction text into logical lines the way Java 1.20.2+ does (#623,
 * docs/findings/09-コマンドの文法-Java-26-3/623-mcfunction-line-continuation.md):
 * each physical line is trimmed; while the joined text ends with `\`, that backslash is removed and the next
 * trimmed physical line is appended. Comment and empty lines inside a continuation are appended as text, and
 * an empty line ends the continuation. A continuation on the last line fails the whole function.
 * `continues: false` reads them like Java before 1.20.2, where a line ends at its line break (#1668).
 */
export function readFunctionLines(source: string, continues = true): FunctionLines {
  const physical = source.split(/\r\n|\r|\n/);
  // Like BufferedReader.lines(): a final terminator does not start another line.
  if (physical.at(-1) === "") physical.pop();
  const lines: FunctionLine[] = [];
  for (let i = 0; i < physical.length; i++) {
    const raw = physical[i]!;
    const start = i;
    let text = javaTrim(raw);
    while (continues && text.endsWith("\\")) {
      if (++i === physical.length) return { ok: false, line: start + 1, reason: "line continuation at end of file" };
      text = text.slice(0, -1) + javaTrim(physical[i]!);
    }
    const indent = raw.search(/[^\x00-\x20]/);
    lines.push({ text, line: start + 1, indent: indent < 0 ? raw.length : indent });
  }
  return { ok: true, lines };
}
