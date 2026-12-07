// Script API の呼び出し結果を例外から値に変える（#634 で host.ts から分割）。

export type HostError = { kind: "unloaded" | "out-of-bounds" | "absent" | "invalid" | "exception" | "unsupported"; message: string };
export type HostResult<T> = { ok: true; value: T } | { ok: false; error: HostError };
export const ok = <T>(value: T): HostResult<T> => ({ ok: true, value });
export const fail = (kind: HostError["kind"], message: string): HostResult<never> => ({ ok: false, error: { kind, message } });
export function attempt<T>(fn: () => T): HostResult<T> {
  try { return ok(fn()); } catch (error) {
    const name = error instanceof Error ? error.name : "";
    const kind = name.includes("UnloadedChunk") ? "unloaded" : name.includes("OutOfWorldBoundaries") ? "out-of-bounds" : name.includes("InvalidEntity") ? "invalid" : "exception";
    return fail(kind, String(error));
  }
}
