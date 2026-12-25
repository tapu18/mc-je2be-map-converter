import { system, world } from "@minecraft/server";
import type { CommandIR } from "@je2be/core/host";
import type { ProbeConfigs } from "../../../bridge/src/probe-contract.ts";
import { commitState, session } from "../main.js";
import { report } from "./snapshot.ts";

declare const PROBE_CONFIG: ProbeConfigs["runtime-actions"];
const config = PROBE_CONFIG;
const {steps} = config;
/**
 * An action compares results with Java, not speed. Several large fills in one action can take longer on a CI
 * runner than an action launched outside a tick may (#1364). Half of BDS's 10,000 ms hang threshold, as for `#minecraft:load`.
 */
const actionTimeBudgetMs = 5000;

const call = (id: string): CommandIR => {
  const source = "function " + id;
  return {source, context: [], command: {name: "function", nodes: [
    {kind: "argument", name: "name", start: 9, end: source.length, value: {kind: "resource", id, tag: false}},
  ]}};
};
// A restart resumes after the restart step that was saved with the world (read once the world has loaded).
let step: number | undefined, due: number | undefined;
let playersReady = !config.waitPlayers;
// Run nothing until the observed area is loaded (a summon into an unloaded chunk fails), always after a restart.
let areaReady = false;
system.afterEvents.scriptEventReceive.subscribe(event => {
  if (event.id === "je2be_scenario:players_ready") playersReady = true;
});
const unsupported: string[] = [];
const probe = system.runInterval(() => {
  if (!session) return;
  if (!playersReady) return;
  if (step === undefined) {
    const saved = world.getDynamicProperty(config.stepProperty);
    step = typeof saved === "number" ? saved : 0;
    areaReady = step === 0 && !config.waitFirstStart;
  }
  if (!areaReady) {
    const overworld = world.getDimension("overworld");
    try {
      if (([[0, 0], [63, 0], [0, 63], [63, 63]] as const).some(([x, z]) => !overworld.getBlock({x, y: -61, z}))) return;
    } catch {
      return;
    }
    areaReady = true;
  }
  // schedule.tick advances only in the runtime's tick, so this is the gap after that tick in either callback order.
  const tick = session.state.schedule.tick;
  let started = 0, ticking = false;
  const timeExpired = () => Date.now() - started >= actionTimeBudgetMs;
  try {
    while (step < steps.length) {
      const current = steps[step]!;
      if ("ticks" in current) {
        due ??= tick + current.ticks;
        if (tick < due) return;
        due = undefined;
      } else if ("restart" in current) {
        // Commit what this gap changed, then stop the runtime so no tick runs between this point and the save:
        // Java saves with its ticks frozen. The bridge stops and restarts BDS on the restart line.
        system.clearRun(probe);
        session.syncScores();
        commitState({get: key => world.getDynamicProperty(key), set: (key, value) => world.setDynamicProperty(key, value)}, session.state);
        world.setDynamicProperty(config.stepProperty, step + 1);
        session.recordScoreTick = () => { throw Error("scenario restart"); };
        console.warn(config.restartMark + JSON.stringify({step, unsupported}));
        return;
      } else {
        const warned = session.unsupportedLines.size;
        started = Date.now();
        // Nothing else runs between the actions of one gap, so they can share what a tick reuses (#1517).
        if (config.inTick && !ticking) {
          session.beginTick(timeExpired);
          ticking = true;
        }
        const result = session.execute(call(current.run), undefined, undefined, {timeExpired});
        if (result.status !== "executed" || !result.projection.ok || "status" in result.core
          || (!result.core.success && result.core.error.endsWith("budget exceeded"))) {
          throw Error(current.run + ": " + JSON.stringify(result));
        }
        // An unsupported command fails like any other; its effect must show up as a recorded difference.
        // The product session fails such lines inside the action function and records them (#679).
        if (session.unsupportedLines.size > warned || !result.core.success && result.core.error.startsWith("unsupported")) unsupported.push(current.run);
        console.warn("[je2be-scenario] " + current.run + " " + JSON.stringify(result.core) + ` ${Date.now() - started} ms`);
      }
      step++;
    }
    system.clearRun(probe);
    session.syncScores();
    report(config, session.state.storage, {unsupported});
  } catch (error) {
    system.clearRun(probe);
    console.warn(config.mark + JSON.stringify({error: String(error)}));
  } finally {
    if (ticking) session.endTick();
  }
}, 1);
