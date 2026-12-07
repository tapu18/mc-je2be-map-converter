import type { CommandIR } from "../command/parser.ts";
import { deserializeCommandIR } from "../command/ir-codec.ts";

export type FunctionLines = { ok: true; lines: CommandIR[] } | { ok: false; error: string };

/**
 * Datapack functions by id. Functions loaded from the runtime pack stay as their serialized lines until
 * a call first needs them (#774): decoding every line at world load stopped BDS by the script watchdog
 * on large packs (#631). `has` and the key order never decode.
 */
export class FunctionTable {
  private readonly stored = new Map<string, CommandIR[] | readonly string[]>();
  private readonly encoded = new Set<string>();

  get size(): number { return this.stored.size; }
  has(id: string): boolean { return this.stored.has(id); }
  keys(): IterableIterator<string> { return this.stored.keys(); }

  /** Store decoded lines. */
  set(id: string, lines: CommandIR[]): this {
    this.stored.set(id, lines);
    this.encoded.delete(id);
    return this;
  }

  /** Store serialized IR lines, decoded once on first use. */
  setEncoded(id: string, lines: readonly string[]): this {
    this.stored.set(id, lines);
    this.encoded.add(id);
    return this;
  }

  /** Decode a function's lines if needed. A failure is not cached as lines, so it reports on every call. */
  read(id: string): FunctionLines | undefined {
    const value = this.stored.get(id);
    if (value === undefined) return undefined;
    if (!this.encoded.has(id)) return {ok: true, lines: value as CommandIR[]};
    const lines: CommandIR[] = [];
    for (const [index, line] of (value as readonly string[]).entries()) {
      const decoded = deserializeCommandIR(line);
      if (!decoded.ok) return {ok: false, error: `invalid function ${id} line ${index + 1}: ${decoded.diagnostic}`};
      lines.push(decoded.document.ir);
    }
    this.set(id, lines);
    return {ok: true, lines};
  }

  /** Decoded lines; throws when a stored function cannot be decoded. */
  get(id: string): CommandIR[] | undefined {
    const read = this.read(id);
    if (read && !read.ok) throw Error(read.error);
    return read?.lines;
  }

  /** Decode every function now; throws on the first failure. For the converter, which validates the pack. */
  decodeAll(): void {
    for (const id of [...this.encoded]) this.get(id);
  }

  clear(): void {
    this.stored.clear();
    this.encoded.clear();
  }

  *entries(): IterableIterator<[string, CommandIR[]]> {
    for (const id of this.stored.keys()) yield [id, this.get(id)!];
  }

  [Symbol.iterator](): IterableIterator<[string, CommandIR[]]> { return this.entries(); }
}
