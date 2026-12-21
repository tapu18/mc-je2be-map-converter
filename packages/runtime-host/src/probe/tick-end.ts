import { system } from "@minecraft/server";
import type { ProbeConfigs } from "../../../bridge/src/probe-contract.ts";
import { session } from "../main.js";
import { report } from "./snapshot.ts";

declare const PROBE_CONFIG: ProbeConfigs["tick-end"];
const config = PROBE_CONFIG;

// Count the runtime ticks that follow a launch from command blocks (runBedrockTickEnd explains when it samples).
const probe = system.runInterval(() => {
  if (!session) return;
  system.clearRun(probe);
  const runtime = session;
  let launched = false, count = 0;
  const marking = <A extends unknown[], R>(launch: (...args: A) => R) => (...args: A): R => {
    launched = true;
    return launch.apply(runtime, args);
  };
  runtime.executeRestricted = marking(runtime.executeRestricted);
  runtime.queueChain = marking(runtime.queueChain);
  const runQueuedChains = runtime.runQueuedChains;
  runtime.runQueuedChains = () => {
    // runTick calls this once, right after syncScores and before schedule advances the tick.
    if (launched) count++;
    else if (count) throw Error("command blocks skipped a tick");
    launched = false;
    runQueuedChains.call(runtime);
    if (count === config.ticks) {
      report(config, runtime.state.storage);
      throw Error("observed");
    }
  };
}, 1);
