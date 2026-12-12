import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { child, readNbtSequence } from "@je2be/core";
import { savedWorldWrites } from "../packages/bridge/src/saved-structure.ts";

export const phases = ["startup", "load", "tick"] as const;
export type Phase = typeof phases[number];
export type Counts = Record<string, number>;

export const failureCodes = ["UNSUPPORTED", "NO_BE_COMMAND", "NATIVE_FAILED", "UNKNOWN_FUNCTION", "FUNCTION_PREPARATION", "BUDGET_EXCEEDED", "COMMAND_FAILED"] as const;

/** The runtime bundle imports this private probe only in the temporary smoke world. */
export function installProbe(world: string, ticks: number): string {
  const scripts = join(world, "behavior_packs", "je2be_init", "scripts");
  const nonce = randomUUID();
  const marker = `JE2BE_SMOKE_${nonce} `;
  writeFileSync(join(scripts, "corpus-probe.js"), `
import { system, world } from "@minecraft/server";
const marker = ${JSON.stringify(marker)};
const send = (...fields) => console.warn(marker + fields.join(" "));
const failures = new Map(), seen = new Set();
let phase = "startup", ids, remaining = ${ticks}, interval, ended = false, tickTag = false, repeated = false;
const flush = () => {
  for (const [key, [events, lines]] of failures) send("line", key, events, lines);
  failures.clear();
};
function close() {
  ended = true;
  flush();
  send("done", ${ticks} - remaining, Number(tickTag), world.getAbsoluteTime());
  if (interval !== undefined) system.clearRun(interval);
}
globalThis.je2beSmoke = {
  functions(names) { ids = new Map([...names].sort().map((name, i) => [name, i + 1])); },
  phase(next) {
    if (ended) return;
    if (next === "init_failed" || next === "tick_stopped") {
      send(next, phase);
      if (next === "init_failed") close();
      return;
    }
    phase = next;
    send(next);
    if (next === "tick") {
      // The runtime starts its interval first.
      interval = system.runInterval(() => {
        if (--remaining === 0) close();
        else if (remaining % 20 === 0) flush();
      }, 1);
    }
  },
  tickTag() { if (!ended) tickTag = true; },
  repeat() { if (!ended && !repeated) { send("repeat"); repeated = true; } },
  functionFailure(id, line, error) {
    if (ended) return;
    const code = line === 0 ? "FUNCTION_PREPARATION"
      : error.startsWith("no BE command for this line") ? "NO_BE_COMMAND"
      : /^(?:skipped: )?unsupported/.test(error) ? "UNSUPPORTED"
      : error === "native command failed" ? "NATIVE_FAILED"
      : /^(?:instruction|branch|depth|time) budget exceeded$/.test(error) ? "BUDGET_EXCEEDED"
      : error === "unknown function" ? "UNKNOWN_FUNCTION" : "COMMAND_FAILED";
    const key = [phase, ids.get(id) ?? 0, code].join(" ");
    const count = failures.get(key) ?? [0, 0];
    count[0]++;
    if (line > 0) {
      const location = key + " " + line;
      if (!seen.has(location)) { seen.add(location); count[1]++; }
    }
    failures.set(key, count);
  },
};
`);
  const main = join(scripts, "main.js");
  writeFileSync(main, 'import "./corpus-probe.js";\n' + readFileSync(main, "utf8"));
  return marker;
}

/** Active WAL evidence of a BE repeating command block that ran. Old or compacted records may be absent. */
export function repeatEvidence(db: string, end: number): boolean {
  const latest = new Map<string, { value: Buffer | undefined; seq: bigint }>();
  for (const { key, value, seq } of savedWorldWrites(db, key => (key.length === 9 || key.length === 13) && key.at(-1) === 0x31)) {
    const chunk = key.toString("hex");
    if (seq > (latest.get(chunk)?.seq ?? -1n)) latest.set(chunk, {value, seq});
  }
  for (const { value } of latest.values()) {
    if (!value) continue;
    for (const { tag } of readNbtSequence(value, "bedrock")) {
      if (tag.type !== "compound" || child(tag, "id")?.value !== "CommandBlock" || child(tag, "LPCommandMode")?.value !== 1) continue;
      const tick = child(tag, "LastExecution");
      if (tick?.type === "long" && tick.value > 0n && tick.value <= BigInt(end)) return true;
    }
  }
  return false;
}
