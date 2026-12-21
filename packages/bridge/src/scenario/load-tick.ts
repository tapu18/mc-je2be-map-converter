import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NbtTag } from "@je2be/core";
import { nbtToPlain } from "@je2be/core";
import { javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { BedrockServer } from "../bedrock.ts";
import { createSimulatedPlayerPack, spawnSimulatedPlayers } from "../simulated-player.ts";
import { observeBedrock, buildConvertedWorld } from "./run.ts";
import type { NormalizedState, Scenario } from "./types.ts";

const SNAPSHOT = "JE2BE_LOAD_TICK ";
/**
 * JSON replacer (as script source) for the storage snapshot. NBT compounds are Maps, numeric arrays are typed arrays
 * (JSON would write an index object that nbtToPlain reads as []) and longs are bigints (JSON throws). Arrays become
 * plain arrays and bigints decimal strings, which nbtToPlain writes unchanged (#584).
 */
const SNAPSHOT_REPLACER = `(_key, value) => value instanceof Map ? {entries: [...value]}
  : ArrayBuffer.isView(value) ? Array.from(value, v => typeof v === "bigint" ? String(v) : v)
  : typeof value === "bigint" ? String(value) : value`;
type Snapshot = { scores: NonNullable<NormalizedState["scores"]>; storage: Record<string, NbtTag> };
/** Diagnostics that leave a function out. Lines without a BE command stay bundled and fail at run time (#353, #354). */
const BUNDLED_LINE_REASONS = new Set(["native rewrite unsupported", "native rewrite changed", "native rewrite differs across grammar versions", "entity NBT selector unsupported", "summon NBT approximated",
  "advancement trigger approximated", "advancement item components approximated", "item appearance approximated", "item effect lost", "game rule without effect",
  // Lines the runtime rejects stay bundled and fail at run time (#624).
  "entity NBT unsupported", "entity equipment target unchecked", "selector name unchecked", "execute step unsupported", "runtime command unsupported",
  "loot command unsupported", "bossbar display approximated", "spectator view approximated", "copper golem stop approximated", "attribute without effect", "damage cause approximated"]);
const bundlingErrors = (diagnostics: { reason: string }[]) => diagnostics.filter(d => !BUNDLED_LINE_REASONS.has(d.reason));

/** BDS keeps ticking between bridge requests. Sample the committed state in the server at the requested tick. */
export function runBedrockLoadTick(scenario: Scenario, javaVersion: string): Promise<{ state: NormalizedState; log: string[] }> {
  return runConvertedProbe(scenario, javaVersion, ticks => `
import { system, world } from "@minecraft/server";
import { restoreState, session } from "./runtime.js";
const probe = system.runInterval(() => {
  if (session?.state.schedule.tick !== ${JSON.stringify(ticks)}) return;
  system.clearRun(probe);
  const committed = restoreState({get: key => world.getDynamicProperty(key)});
  if (committed.schedule.tick !== session.state.schedule.tick) throw Error("uncommitted tick");
  report(committed.storage);
}, 1);
`);
}

/**
 * Java runs each tick's functions before its command blocks; BE runs command blocks first. Count ticks from the first
 * one in which a converted command block launched the runtime, since BE loads its chunk later than Java starts (the
 * scenario must keep its tick function idle until then). Sample in the runtime tick that follows the N-th such launch,
 * after projecting the scores its command blocks left pending and running the chains they moved after the command
 * blocks (#236, #370), before the tick function and `schedule`: the state at the end of Java's tick N.
 */
export function runBedrockTickEnd(scenario: Scenario, javaVersion: string): Promise<{ state: NormalizedState; log: string[] }> {
  return runConvertedProbe(scenario, javaVersion, ticks => `
import { system } from "@minecraft/server";
import { session } from "./runtime.js";
const probe = system.runInterval(() => {
  if (!session) return;
  system.clearRun(probe);
  let launched = false, count = 0;
  for (const name of ["executeRestricted", "queueChain"]) {
    const launch = session[name];
    session[name] = function (...args) {
      launched = true;
      return launch.apply(session, args);
    };
  }
  const runQueuedChains = session.runQueuedChains;
  session.runQueuedChains = function () {
    // runTick calls this once, right after syncScores and before schedule advances the tick.
    if (launched) count++;
    else if (count) throw Error("command blocks skipped a tick");
    launched = false;
    runQueuedChains.call(session);
    if (count === ${JSON.stringify(ticks)}) {
      report(session.state.storage);
      throw Error("observed");
    }
  };
}, 1);
`);
}

async function runConvertedProbe(scenario: Scenario, javaVersion: string, probe: (ticks: number) => string): Promise<{ state: NormalizedState; log: string[] }> {
  const log: string[] = [];
  const action = scenario.actions.at(-1);
  if (!action || !("ticks" in action)) throw Error("load-tick must end with a tick step");
  const grammar = javaGrammarSources().find(source => source.version === javaVersion);
  if (!grammar) throw Error("fixed Java grammar source missing");
  await setupJavaGrammar(grammar);
  const converted = await buildConvertedWorld({...scenario, actions: scenario.actions.slice(0, -1)}, log);
  try {
    if (bundlingErrors(converted.report.datapacks.diagnostics).length) throw Error(log.join("\n"));
    const scripts = join(converted.world, "behavior_packs", "je2be_init", "scripts");
    const main = join(scripts, "main.js");
    // Observe inside the converter's pack so the probe can access its session and dynamic properties.
    writeFileSync(join(scripts, "runtime.js"), readFileSync(main));
    writeFileSync(main, probe(action.ticks) + `
import { world as observed } from "@minecraft/server";
function report(storage) {
  const scores = Object.fromEntries(${JSON.stringify(scenario.observe.scores ?? [])}.map(id => {
    const objective = observed.scoreboard.getObjective(id);
    return [id, Object.fromEntries(objective.getScores().map(row => [row.participant.displayName, row.score]))];
  }));
  const values = Object.fromEntries(${JSON.stringify(scenario.observe.storage ?? [])}.map(id => [id, storage.get(id)]));
  console.warn(${JSON.stringify(SNAPSHOT)} + JSON.stringify({scores, storage: values},
    ${SNAPSHOT_REPLACER}));
}
`);
    const bds = await BedrockServer.start({world: converted.world, worldSettings: "preserve"});
    try {
      const line = await bds.waitForLog(l => l.includes(SNAPSHOT), 30_000, "load-tick snapshot");
      const snapshot = JSON.parse(line.slice(line.indexOf(SNAPSHOT) + SNAPSHOT.length),
        (_key, value) => value?.entries && Array.isArray(value.entries) ? new Map(value.entries) : value) as Snapshot;
      return {
        state: {
          scores: snapshot.scores,
          storage: Object.fromEntries(Object.entries(snapshot.storage).map(([id, tag]) => [id, nbtToPlain(tag)])),
        },
        log: [...log, line],
      };
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(converted.work, {recursive: true, force: true});
  }
}

const ACTIONS_SNAPSHOT = "JE2BE_ACTIONS ";
const ACTION_NAMESPACE = "je2be_scenario";
const ACTIONS_RESTART = "JE2BE_ACTIONS_RESTART ";
const STEP_PROPERTY = "je2be_scenario:step";
type RuntimeStep = { run: string } | { ticks: number } | { restart: true };

/** Brings the scenario's players into a BDS without Beta APIs, which GameTest's simulated players need. Returns how they leave. */
export type JoinPlayers = (bds: BedrockServer, names: readonly string[]) => Promise<() => void>;

/**
 * BE has no RCON-equivalent way to run Java commands through the runtime. Each `run` action becomes a
 * function in a scenario-only namespace, so the converter rewrites it like any datapack function.
 * The probe calls those functions from a writable tick at the same schedule tick as Java's frozen gap.
 */
export async function runBedrockRuntimeActions(scenario: Scenario, javaVersion: string, joinPlayers?: JoinPlayers): Promise<{ state: NormalizedState; log: string[] }> {
  const log: string[] = [];
  const steps: RuntimeStep[] = scenario.actions.map((action, index) => {
    if ("run" in action) return {run: `${ACTION_NAMESPACE}:action/${index}`};
    if ("ticks" in action || "restart" in action) return action;
    throw Error(`${scenario.id}: bedrockRuntime "actions" supports only run, ticks and restart`);
  });
  const restarts = steps.some(step => "restart" in step);
  // Waiting for the area lets the runtime tick; that is unobservable only without load and tick functions.
  const tags = scenario.datapack?.functionTags ?? {};
  const waitFirstStart = !("minecraft:load" in tags) && !("minecraft:tick" in tags);
  if (restarts && (scenario.players?.length || scenario.loadedDimensions?.length)) {
    throw Error(`${scenario.id}: restart cannot be combined with players or loadedDimensions`);
  }
  const functions = Object.fromEntries(scenario.actions.flatMap((action, index) =>
    "run" in action ? [[`${ACTION_NAMESPACE}:action/${index}`, [action.run]]] : []));
  const grammar = javaGrammarSources().find(source => source.version === javaVersion);
  if (!grammar) throw Error("fixed Java grammar source missing");
  await setupJavaGrammar(grammar);
  const converted = await buildConvertedWorld({
    ...scenario, actions: [],
    datapack: {...scenario.datapack, functions: {...scenario.datapack?.functions, ...functions}},
  }, log);
  const playerPack = scenario.players?.length && !joinPlayers ? createSimulatedPlayerPack(scenario.players, true) : undefined;
  try {
    if (bundlingErrors(converted.report.datapacks.diagnostics).length) throw Error(log.join("\n"));
    const scripts = join(converted.world, "behavior_packs", "je2be_init", "scripts");
    const main = join(scripts, "main.js");
    writeFileSync(join(scripts, "runtime.js"), readFileSync(main));
    writeFileSync(main, `
import { system, world } from "@minecraft/server";
import { commitState, session } from "./runtime.js";
const steps = ${JSON.stringify(steps)};
const call = id => {
  const source = "function " + id;
  return {source, context: [], command: {name: "function", nodes: [
    {kind: "argument", name: "name", start: 9, end: source.length, value: {kind: "resource", id, tag: false}},
  ]}};
};
// A restart resumes after the restart step that was saved with the world (read once the world has loaded).
let step, due;
let playersReady = ${!scenario.players?.length && !scenario.loadedDimensions?.length};
// Run nothing until the observed area is loaded (a summon into an unloaded chunk fails), always after a restart.
let areaReady;
system.afterEvents.scriptEventReceive.subscribe(event => {
  if (event.id === "je2be_scenario:players_ready") playersReady = true;
});
const unsupported = [];
const probe = system.runInterval(() => {
  if (!session) return;
  if (!playersReady) return;
  if (step === undefined) {
    step = world.getDynamicProperty(${JSON.stringify(STEP_PROPERTY)}) ?? 0;
    areaReady = step === 0 && ${!waitFirstStart};
  }
  if (!areaReady) {
    const overworld = world.getDimension("overworld");
    try {
      if ([[0, 0], [63, 0], [0, 63], [63, 63]].some(([x, z]) => !overworld.getBlock({x, y: -61, z}))) return;
    } catch {
      return;
    }
    areaReady = true;
  }
  // schedule.tick advances only in the runtime's tick, so this is the gap after that tick in either callback order.
  const tick = session.state.schedule.tick;
  try {
    while (step < steps.length) {
      const current = steps[step];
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
        world.setDynamicProperty(${JSON.stringify(STEP_PROPERTY)}, step + 1);
        session.recordScoreTick = () => { throw Error("scenario restart"); };
        console.warn(${JSON.stringify(ACTIONS_RESTART)} + JSON.stringify({step, unsupported}));
        return;
      } else {
        const warned = session.unsupportedLines.size;
        const result = session.execute(call(current.run));
        if (result.status !== "executed" || !result.projection.ok || "status" in result.core
          || (!result.core.success && result.core.error.endsWith("budget exceeded"))) {
          throw Error(current.run + ": " + JSON.stringify(result));
        }
        // An unsupported command fails like any other; its effect must show up as a recorded difference.
        // The product session fails such lines inside the action function and records them (#679).
        if (session.unsupportedLines.size > warned || !result.core.success && result.core.error.startsWith("unsupported")) unsupported.push(current.run);
        console.warn("[je2be-scenario] " + current.run + " " + JSON.stringify(result.core));
      }
      step++;
    }
    system.clearRun(probe);
    session.syncScores();
    const scores = Object.fromEntries(${JSON.stringify(scenario.observe.scores ?? [])}.map(id => {
      const objective = world.scoreboard.getObjective(id);
      return [id, Object.fromEntries((objective?.getScores() ?? []).map(row => [row.participant.displayName, row.score]))];
    }));
    const storage = Object.fromEntries(${JSON.stringify(scenario.observe.storage ?? [])}.map(id => [id, session.state.storage.get(id)]));
    console.warn(${JSON.stringify(ACTIONS_SNAPSHOT)} + JSON.stringify({scores, storage, unsupported},
      ${SNAPSHOT_REPLACER}));
  } catch (error) {
    system.clearRun(probe);
    console.warn(${JSON.stringify(ACTIONS_SNAPSHOT)} + JSON.stringify({error: String(error)}));
  }
}, 1);
`);
    let bds = await BedrockServer.start({
      world: converted.world,
      worldSettings: "preserve",
      ...(playerPack && {behaviorPacks: [playerPack], betaApis: true}),
      ...(joinPlayers && {betaApis: false}),
    });
    let leave: (() => void) | undefined;
    try {
      // Observer loading only: simulated players do not make other dimensions tick.
      for (const dimension of scenario.loadedDimensions ?? []) {
        const loaded = await bds.exec(`execute in ${dimension} run tickingarea add 0 0 0 63 0 63 scenario_observe true`);
        if (!loaded.ok) throw Error(`scenario dimension ${dimension}: ${loaded.error}`);
        const deadline = Date.now() + 60_000;
        while (!(await bds.request<boolean>("loaded", {dimension, pos: [0, 80, 0]})).result) {
          if (Date.now() > deadline) throw Error(`scenario dimension ${dimension} did not load`);
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      }
      if (scenario.players?.length) {
        if (joinPlayers) leave = await joinPlayers(bds, scenario.players);
        else await spawnSimulatedPlayers(bds, scenario.players, true);
      }
      if (scenario.players?.length || scenario.loadedDimensions?.length) {
        const ready = await bds.exec("scriptevent je2be_scenario:players_ready ready");
        if (!ready.ok) throw Error(`bedrock runtime players ready: ${ready.error}`);
      }
      const unsupportedBefore: string[] = [];
      const earlierLogs: string[] = [];
      let line = await bds.waitForLog(l => l.includes(ACTIONS_SNAPSHOT) || l.includes(ACTIONS_RESTART), 60_000, "actions snapshot");
      while (line.includes(ACTIONS_RESTART)) {
        const marker = JSON.parse(line.slice(line.indexOf(ACTIONS_RESTART) + ACTIONS_RESTART.length)) as {step: number; unsupported: string[]};
        unsupportedBefore.push(...marker.unsupported);
        earlierLogs.push(...bds.log);
        bds = await bds.restart();
        line = await bds.waitForLog(l => l.includes(ACTIONS_SNAPSHOT) || l.includes(ACTIONS_RESTART), 60_000, "actions snapshot after restart");
      }
      const snapshot = JSON.parse(line.slice(line.indexOf(ACTIONS_SNAPSHOT) + ACTIONS_SNAPSHOT.length),
        (_key, value) => value?.entries && Array.isArray(value.entries) ? new Map(value.entries) : value) as (Snapshot & {unsupported: string[]}) | {error: string};
      if ("error" in snapshot) throw Error(`bedrock runtime actions: ${snapshot.error}\n${log.join("\n")}`);
      const state: NormalizedState = await observeBedrock(bds, scenario.observe);
      if (scenario.observe.scores) state.scores = snapshot.scores;
      if (scenario.observe.storage) {
        state.storage = Object.fromEntries(Object.entries(snapshot.storage).map(([id, tag]) => [id, tag === undefined ? undefined : nbtToPlain(tag)]));
      }
      snapshot.unsupported.unshift(...unsupportedBefore);
      if (snapshot.unsupported.length) console.log(`${scenario.id}: BE ランタイムが未対応として失敗した操作\n  ${snapshot.unsupported.map(id => `${id}: ${functions[id]![0]}`).join("\n  ")}`);
      return {state, log: [...log, ...earlierLogs, ...bds.log, line]};
    } finally {
      leave?.();
      await bds.stop();
    }
  } finally {
    if (playerPack) rmSync(playerPack, {recursive: true, force: true});
    rmSync(converted.work, {recursive: true, force: true});
  }
}
