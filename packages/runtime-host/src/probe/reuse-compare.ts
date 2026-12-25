import type { ReuseKind, ReuseObserver } from "../probe-hooks.ts";

// 使い回した値と取り直した値の比較（#1517）。ゲーム内のプローブ（reuse-check.ts）と単体テストで共有する。

type Difference = {path: string; kept: unknown; again: unknown};
const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;
/** Named members of a Map or an object. The order is not compared: Java compounds and scoreboards have none. */
const members = (value: object): Map<unknown, unknown> => value instanceof Map ? value : new Map(Object.entries(value));

/** The first place where two values differ. An absent member equals an undefined one; lists compare in order. */
export function firstDifference(kept: unknown, again: unknown, path = ""): Difference | undefined {
  if (Object.is(kept, again)) return;
  if (!isObject(kept) || !isObject(again) || Array.isArray(kept) !== Array.isArray(again) || kept instanceof Map !== again instanceof Map) return {path, kept, again};
  const a = members(kept), b = members(again);
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const found = firstDifference(a.get(key), b.get(key), `${path}.${String(key)}`);
    if (found) return found;
  }
}

/** One console line holds it, whatever it is. */
export function shown(value: unknown): string {
  const text = JSON.stringify(value, (_, part: unknown) => typeof part === "bigint" ? `${part}L` : part instanceof Map ? Object.fromEntries(part) : part) ?? "nothing";
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/** Different places reported in full. All are counted. */
const REPORTS = 20;

export type ReuseCounts = {hits: Partial<Record<ReuseKind, number>>; mismatches: number};

/** Report each mismatch once per kind and function line: what was reused, where, and the last writing operation before it. */
export function reuseChecker(report: (message: string) => void): {observer: ReuseObserver; counts: ReuseCounts} {
  const counts: ReuseCounts = {hits: {}, mismatches: 0}, seen = new Set<string>();
  let state: Parameters<ReuseObserver["started"]>[0] | undefined, last = "nothing", checking = false;
  return {counts, observer: {
    started(started) { state = started; },
    ran(operation) { if (!checking) last = operation; },
    hit(kind, what, kept, again) {
      // Reading again can itself go through another kind of reuse.
      if (checking) return;
      checking = true;
      try {
        counts.hits[kind] = (counts.hits[kind] ?? 0) + 1;
        let difference: Difference | undefined;
        try { difference = firstDifference(kept, again()); }
        catch (error) { difference = {path: "", kept, again: `failed: ${error}`}; }
        if (!difference) return;
        counts.mismatches++;
        const line = state?.executing, place = line ? `function ${line.function} line ${line.line}` : "command", key = `${kind} ${place}`;
        if (seen.has(key) || seen.size === REPORTS) return;
        seen.add(key);
        report(`${kind} ${what} at ${place}, after ${last}: ${difference.path || "value"} kept ${shown(difference.kept)}, read again ${shown(difference.again)}`.replace(/\s*\n\s*/g, " "));
      } finally { checking = false; }
    },
  }};
}
