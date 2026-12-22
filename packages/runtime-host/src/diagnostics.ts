import type { FunctionLine } from "@je2be/core/host";

// 失敗の診断（#905）。Java と同じくプレイヤーのチャットには出さず、コンテンツログにだけ書く。

/** Why a command failed. `docs/runtime-architecture.md` lists them for authors; `tools/smoke-corpus.ts` counts them. */
export type FailureCode = "UNSUPPORTED" | "NO_BE_COMMAND" | "NATIVE_SYNTAX" | "NATIVE_FAILED" | "UNKNOWN_FUNCTION" | "FUNCTION_PREPARATION"
  | "BUDGET_EXCEEDED" | "STORE_FAILED" | "COMMAND_FAILED" | "BEDROCK_FAILED";

/** The failure of a function line that has neither a runtime family nor a BE rewrite (#353). */
export const UNDELEGATED = "no BE command for this line";
export const NATIVE_FAILED = "native command failed";
/** Start of the failure of a Bedrock implementation that replaces a function (#1152). */
export const BEDROCK_FAILED = "Bedrock implementation failed";

/** Classify a core failure. `line` is 0 when the function could not be decoded or expanded. */
export function failureCode(line: number, error: string): FailureCode {
  return error.startsWith(BEDROCK_FAILED) ? "BEDROCK_FAILED"
    : line === 0 ? "FUNCTION_PREPARATION"
    : error.startsWith(UNDELEGATED) ? "NO_BE_COMMAND"
    : /^(?:skipped: )?unsupported/.test(error) ? "UNSUPPORTED"
    : error === NATIVE_FAILED ? "NATIVE_FAILED"
    // BDS throws this for a delegated command it cannot parse, which Java could.
    : error.includes("Syntax error: ") ? "NATIVE_SYNTAX"
    : /^(?:instruction|branch|depth|time) budget exceeded$/.test(error) ? "BUDGET_EXCEEDED"
    : error === "unknown function" ? "UNKNOWN_FUNCTION" : "COMMAND_FAILED";
}

/** Failures Java has too. A map may rely on them, so only the detailed mode reports them. */
const ordinary: ReadonlySet<FailureCode> = new Set(["NATIVE_FAILED", "UNKNOWN_FUNCTION", "BUDGET_EXCEEDED", "COMMAND_FAILED"]);

/** World dynamic property that keeps the detailed mode across restarts, so that it also covers `#minecraft:load`. */
export const DETAIL_PROPERTY = "je2be:diagnostics";

/** Different reasons reported for one function that cannot be prepared; they may contain the caller's values. */
const PREPARATION_LIMIT = 5;

/** Writes each place's failure once per code: `[je2be] <CODE> function <id> line <line>: <command> (<reason>)`. */
export class Diagnostics {
  /** Also report failures that Java has too (`/je2be:diagnostics on`). */
  detailed = false;
  private readonly seen = new Set<string>();
  private readonly preparations = new Map<string, number>();
  private readonly warn: (message: string) => void;
  constructor(warn: (message: string) => void = message => console.warn(message)) { this.warn = warn; }

  /** `origin` is the innermost function line, or undefined for a command outside functions. */
  report(code: FailureCode, origin: FunctionLine | undefined, source: string | undefined, reason?: string): void {
    if (!this.detailed && ordinary.has(code)) return;
    const place = !origin ? "command" : `function ${origin.function}${origin.line ? ` line ${origin.line}` : ""}`;
    // A function that cannot be prepared fails as a whole; its reasons differ by the caller's arguments.
    const key = `${code} ${place} ${origin?.line ? "" : source ?? reason}`;
    if (this.seen.has(key)) return;
    if (code === "FUNCTION_PREPARATION") {
      const reported = this.preparations.get(place) ?? 0;
      if (reported === PREPARATION_LIMIT) return;
      this.preparations.set(place, reported + 1);
    }
    this.seen.add(key);
    const detail = source === undefined ? reason ?? "" : source + (reason ? ` (${reason})` : "");
    // BDS errors span lines, and the log keeps one failure per line.
    this.warn(`[je2be] ${code} ${place}: ${detail.replace(/\s*\n\s*/g, " ")}`);
  }

  /**
   * Write a free-form line once per `place` (#959): a repeating command block would write it every tick.
   * `place` names where and why, e.g. a chain block's dimension, position and error.
   */
  once(place: string, message: string): void {
    const key = `once ${place}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.warn(message);
  }

  /** Turning the mode on starts over, so that failures already reported appear again next to the new ones. */
  setDetailed(on: boolean): void {
    this.detailed = on;
    if (!on) return;
    this.seen.clear();
    this.preparations.clear();
  }
}
