import { system, world } from "@minecraft/server";
import type { ProbeConfigs } from "../../../bridge/src/probe-contract.ts";
import { probeHooks } from "../main.js";

declare const PROBE_CONFIG: ProbeConfigs["smoke-corpus"];
const {marker, ticks} = PROBE_CONFIG;

const send = (...fields: (string | number)[]) => console.warn(marker + fields.join(" "));
const failures = new Map<string, [events: number, lines: number]>(), seen = new Set<string>();
let phase = "startup", ids: ReadonlyMap<string, number> = new Map(), remaining = ticks, interval: number | undefined;
let ended = false, tickTag = false, repeated = false;
const flush = () => {
  for (const [key, [events, lines]] of failures) send("line", key, events, lines);
  failures.clear();
};
function close() {
  ended = true;
  flush();
  send("done", ticks - remaining, Number(tickTag), world.getAbsoluteTime());
  if (interval !== undefined) system.clearRun(interval);
}
probeHooks.smoke = {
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
  // The runtime classifies the failure (packages/runtime-host/src/diagnostics.ts).
  functionFailure(id, line, code) {
    if (ended) return;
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
