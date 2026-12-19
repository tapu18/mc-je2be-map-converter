import type { CommandIR } from "../command/parser.ts";
import { deserializeCommandIR } from "../command/ir-codec.ts";

export type FunctionLines = { ok: true; lines: CommandIR[]; numbers?: readonly number[] } | { ok: false; error: string };

/**
 * Where the 1-based file line of a command leaves the running count: `[command index, file line]` in command order.
 * Commands between two entries are on consecutive lines. A function without blank, comment or joined lines needs none (#905).
 */
export type LineJumps = readonly (readonly [number, number])[];

/** The jumps of a function whose commands start on these file lines, or undefined when they are 1, 2, 3… */
export function lineJumps(numbers: readonly number[]): LineJumps | undefined {
  const jumps = numbers.flatMap((line, index): [number, number][] => line === (numbers[index - 1] ?? 0) + 1 ? [] : [[index, line]]);
  return jumps.length ? jumps : undefined;
}

function fileLines(count: number, jumps: LineJumps): number[] {
  const numbers: number[] = [];
  let next = 0;
  for (let index = 0, line = 1; index < count; index++, line++) {
    if (jumps[next]?.[0] === index) line = jumps[next++]![1];
    numbers.push(line);
  }
  return numbers;
}

const invalidLine = (id: string, index: number, diagnostic: string) => `invalid function ${id} line ${index + 1}: ${diagnostic}`;

/**
 * Datapack functions by id. Functions loaded from the runtime pack stay as their serialized lines until
 * a call first needs them (#774): decoding every line at world load stopped BDS by the script watchdog
 * on large packs (#631). `has` and the key order never decode.
 */
export class FunctionTable {
  private readonly stored = new Map<string, CommandIR[] | readonly string[]>();
  private readonly encoded = new Set<string>();
  private readonly jumps = new Map<string, LineJumps>();
  private readonly numbers = new Map<string, readonly number[]>();

  get size(): number { return this.stored.size; }
  has(id: string): boolean { return this.stored.has(id); }
  keys(): IterableIterator<string> { return this.stored.keys(); }

  /** Store decoded lines. */
  set(id: string, lines: CommandIR[]): this {
    this.stored.set(id, lines);
    this.encoded.delete(id);
    this.jumps.delete(id);
    this.numbers.delete(id);
    return this;
  }

  /** Store serialized IR lines, decoded once on first use. `jumps` gives their lines in the source file. */
  setEncoded(id: string, lines: readonly string[], jumps?: LineJumps): this {
    this.set(id, []);
    this.stored.set(id, lines);
    if (jumps) this.jumps.set(id, jumps);
    this.encoded.add(id);
    return this;
  }

  /** Decode a function's lines if needed. A failure is not cached as lines, so it reports on every call. */
  read(id: string): FunctionLines | undefined {
    const value = this.stored.get(id);
    if (value === undefined) return undefined;
    if (!this.encoded.has(id)) {
      const numbers = this.numbers.get(id);
      return {ok: true, lines: value as CommandIR[], ...(numbers && {numbers})};
    }
    const lines: CommandIR[] = [];
    for (const [index, line] of (value as readonly string[]).entries()) {
      const decoded = deserializeCommandIR(line);
      if (!decoded.ok) return {ok: false, error: invalidLine(id, index, decoded.diagnostic)};
      lines.push(decoded.document.ir);
    }
    const jumps = this.jumps.get(id);
    this.set(id, lines);
    if (jumps) this.numbers.set(id, fileLines(lines.length, jumps));
    return this.read(id);
  }

  /** Decoded lines; throws when a stored function cannot be decoded. */
  get(id: string): CommandIR[] | undefined {
    const read = this.read(id);
    if (read && !read.ok) throw Error(read.error);
    return read?.lines;
  }

  /**
   * Every line of the functions `ids` (all by default) that `mayMatch` does not rule out, in order. It sees the
   * serialized line, so the lines it rejects are never decoded (#936); lines that are already decoded all come back,
   * so callers still check the IR.
   * Throws when a line it lets through cannot be decoded.
   */
  *search(mayMatch: (serialized: string) => boolean, ids: Iterable<string> = this.stored.keys()): IterableIterator<[id: string, line: CommandIR]> {
    for (const id of ids) for (const [index, line] of (this.stored.get(id) ?? []).entries()) {
      if (typeof line !== "string") { yield [id, line]; continue; }
      if (!mayMatch(line)) continue;
      const decoded = deserializeCommandIR(line);
      if (!decoded.ok) throw Error(invalidLine(id, index, decoded.diagnostic));
      yield [id, decoded.document.ir];
    }
  }

  clear(): void {
    this.stored.clear();
    this.encoded.clear();
    this.jumps.clear();
    this.numbers.clear();
  }

  *entries(): IterableIterator<[string, CommandIR[]]> {
    for (const id of this.stored.keys()) yield [id, this.get(id)!];
  }

  [Symbol.iterator](): IterableIterator<[string, CommandIR[]]> { return this.entries(); }
}
