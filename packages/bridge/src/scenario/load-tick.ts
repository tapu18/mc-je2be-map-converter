import { rmSync } from "node:fs";
import { join } from "node:path";
import type { NbtTag } from "@je2be/core";
import { nbtToPlain } from "@je2be/core";
import { javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { BedrockServer, reusesInTick, skipLines, verifyReuse } from "../bedrock.ts";
import { installPackProbe } from "../pack-probe.ts";
import type { RuntimeStep } from "../probe-contract.ts";
import { createSimulatedPlayerPack, spawnSimulatedPlayers } from "../simulated-player.ts";
import { observeBedrock, buildConvertedWorld } from "./run.ts";
import type { NormalizedState, Scenario } from "./types.ts";

const SNAPSHOT = "JE2BE_LOAD_TICK ";
type Snapshot = { scores: NonNullable<NormalizedState["scores"]>; storage: Record<string, NbtTag> };
/** Diagnostics for lines that stay bundled, including lines that fail at run time (#353, #354). */
const BUNDLED_LINE_REASONS = new Set(["native rewrite unsupported", "native rewrite changed", "native rewrite differs across grammar versions", "entity NBT selector unsupported", "summon NBT approximated", "mannequin NBT approximated",
  "advancement trigger approximated", "advancement item components approximated", "item appearance approximated", "item effect lost", "game rule without effect",
  // Lines the runtime rejects stay bundled and fail at run time (#624).
  "entity NBT unsupported", "entity equipment target unchecked", "selector name unchecked", "selector frame unchecked", "frame item type limited", "dropped item replaced", "dropped item NBT partial", "execute step unsupported", "runtime command unsupported",
  "block tag condition ambiguous", "loot command unsupported", "bossbar display approximated", "spectator view approximated", "copper golem stop approximated", "attribute without effect", "damage cause approximated"]);
const bundlingErrors = (diagnostics: { reason: string }[]) => diagnostics.filter(d => !BUNDLED_LINE_REASONS.has(d.reason));

/** BDS keeps ticking between bridge requests. Sample the committed state in the server at the requested tick. */
export function runBedrockLoadTick(scenario: Scenario, javaVersion: string): Promise<{ state: NormalizedState; log: string[] }> {
  return runConvertedProbe(scenario, javaVersion, "load-tick");
}

/**
 * Java runs each tick's functions before its command blocks; BE runs command blocks first. Count ticks from the first
 * one in which a converted command block launched the runtime, since BE loads its chunk later than Java starts (the
 * scenario must keep its tick function idle until then). Sample in the runtime tick that follows the N-th such launch,
 * after projecting the scores its command blocks left pending and running the chains they moved after the command
 * blocks (#236, #370), before the tick function and `schedule`: the state at the end of Java's tick N.
 */
export function runBedrockTickEnd(scenario: Scenario, javaVersion: string): Promise<{ state: NormalizedState; log: string[] }> {
  return runConvertedProbe(scenario, javaVersion, "tick-end");
}

async function runConvertedProbe(scenario: Scenario, javaVersion: string, probe: "load-tick" | "tick-end"): Promise<{ state: NormalizedState; log: string[] }> {
  const log: string[] = [];
  const action = scenario.actions.at(-1);
  if (!action || !("ticks" in action)) throw Error("load-tick must end with a tick step");
  const grammar = javaGrammarSources().find(source => source.version === javaVersion);
  if (!grammar) throw Error("fixed Java grammar source missing");
  await setupJavaGrammar(grammar);
  const converted = await buildConvertedWorld({...scenario, actions: scenario.actions.slice(0, -1)}, log);
  try {
    if (bundlingErrors(converted.report.datapacks.diagnostics).length) throw Error(log.join("\n"));
    // Observe inside the converter's pack so the probe can access its session and dynamic properties.
    installPackProbe(join(converted.world, "behavior_packs", "je2be_init"), probe, {
      mark: SNAPSHOT, ticks: action.ticks, scores: scenario.observe.scores ?? [], storage: scenario.observe.storage ?? [],
    });
    const bds = await BedrockServer.start({world: converted.world, worldSettings: "preserve", verifyReuse: verifyReuse(), skipLines: skipLines()});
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
    installPackProbe(join(converted.world, "behavior_packs", "je2be_init"), "runtime-actions", {
      mark: ACTIONS_SNAPSHOT, scores: scenario.observe.scores ?? [], storage: scenario.observe.storage ?? [],
      steps, restartMark: ACTIONS_RESTART, stepProperty: STEP_PROPERTY,
      waitPlayers: Boolean(scenario.players?.length || scenario.loadedDimensions?.length), waitFirstStart, inTick: reusesInTick(),
    });
    let bds = await BedrockServer.start({
      world: converted.world,
      worldSettings: "preserve",
      verifyReuse: verifyReuse(), skipLines: skipLines(),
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
        else {
          await spawnSimulatedPlayers(bds, scenario.players, true);
          // GameTest sets a respawn point of its own when it spawns a player, as in run.ts. Match Java's initial state.
          const reset = await bds.request("playerResetSpawn", {names: scenario.players});
          if (!reset.ok) throw Error(`bedrock player reset failed: ${reset.error}`);
        }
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
