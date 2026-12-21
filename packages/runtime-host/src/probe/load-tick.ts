import { system, world } from "@minecraft/server";
import type { ProbeConfigs } from "../../../bridge/src/probe-contract.ts";
import { restoreState, session } from "../main.js";
import { report } from "./snapshot.ts";

declare const PROBE_CONFIG: ProbeConfigs["load-tick"];
const config = PROBE_CONFIG;

// Sample the committed state in the server at the requested tick.
const probe = system.runInterval(() => {
  if (session?.state.schedule.tick !== config.ticks) return;
  system.clearRun(probe);
  const committed = restoreState({get: key => world.getDynamicProperty(key), set: () => { throw Error("read-only probe"); }});
  if (committed?.schedule.tick !== session.state.schedule.tick) throw Error("uncommitted tick");
  report(config, committed.storage);
}, 1);
