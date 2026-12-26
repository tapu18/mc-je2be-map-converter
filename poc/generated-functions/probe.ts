import { system, world } from "@minecraft/server";
import { RuntimeState } from "../../packages/core/src/runtime/command.ts";
import { loadDatapacks, type Datapacks } from "../../packages/core/src/runtime/datapacks.ts";
import { projectAllScores } from "../../packages/runtime-host/src/holders.ts";
import { RuntimeSession } from "../../packages/runtime-host/src/host.ts";
import { runTick } from "../../packages/runtime-host/src/loop.ts";
import * as module from "./generated.js";
import { blockStates, datapacks, nativeCommands } from "./fixture.js";
import { closureModule, nesting } from "./closures.ts";
import { generated, installGenerated, modes, useMode, type GeneratedModule, type Mode } from "./runtime.ts";
import { call, entityTags, initialize, stubState } from "./stub.ts";

const packs = datapacks as Datapacks;
installGenerated(module as GeneratedModule, closureModule);
const MARK = "GENERATED ";
const answer = (id: number, result: unknown) => { console.warn(MARK + JSON.stringify({id, ...result as object})); };

/** Script API のないホストで、`ms` 以上かかるまで関数を呼び続ける。1 命令の時間は解釈か生成コードの費用だけになる。 */
function stub({name, mode, ms, entities}: {name: string; mode: Mode; ms: number; entities: number}) {
  useMode(mode);
  const state = stubState(packs, {entities}), id = `bench:${name}`;
  // 1 回目は行の復元を含むので、計時しない。
  call(state, id);
  const {result, instructions, branches} = call(state, id);
  if ("budget" in result) throw Error(`${id}: ${JSON.stringify(result)}`);
  let batch = 1, calls = 0, elapsed = 0;
  while (elapsed < ms) {
    const start = Date.now();
    for (let i = 0; i < batch; i++) call(state, id);
    const took = Date.now() - start;
    if (took < 20 && !calls) { batch *= 2; continue; }
    calls += batch; elapsed += took;
  }
  return {calls, ms: elapsed, instructions, branches, us: elapsed * 1000 / calls / instructions};
}

/** 新しい状態で 1 回目の呼び出しを測る。解釈は行の復元、生成コードは関数の組み立て、クロージャは復元と組み立てを含む。 */
function first({name, mode, entities, rounds}: {name: string; mode: Mode; entities: number; rounds: number}) {
  useMode(mode);
  const times: {first: number; second: number}[] = [];
  for (let i = 0; i < rounds; i++) {
    const state = stubState(packs, {entities}), a = Date.now();
    call(state, `bench:${name}`);
    const b = Date.now();
    call(state, `bench:${name}`);
    times.push({first: b - a, second: Date.now() - b});
  }
  return {times};
}

function stopped({name, entities}: {name: string; entities: number}) {
  const run = (mode: Mode) => {
    useMode(mode);
    delete generated.stopped;
    const start = Date.now(), {result} = call(stubState(packs, {entities}), `bench:${name}`);
    return {result: mode === "interpreted" ? result : generated.stopped ?? result, ms: Date.now() - start};
  };
  return Object.fromEntries(modes.map(mode => [mode, run(mode)]));
}

/** ネイティブのスタックに収まる、いちばん深い再帰。`#depth` の初期値で深さを決める（120 で止まる関数）。 */
function deepest({name, limit}: {name: string; limit?: number}) {
  const before = nesting.limit;
  nesting.limit = limit ?? before;
  const fits = (mode: Mode, depth: number) => {
    useMode(mode);
    const state = stubState(packs, {entities: 1});
    state.scores.set("#depth", "bench", 120 - depth);
    try { return "success" in call(state, `bench:${name}`).result; } catch { return false; }
  };
  const found = Object.fromEntries(modes.map(mode => {
    let low = 0, high = 121;
    while (high - low > 1) { const middle = low + high >> 1; if (fits(mode, middle)) low = middle; else high = middle; }
    return [mode, low];
  }));
  nesting.limit = before;
  return found;
}

const dimension = () => world.getDimension("overworld");
/** 製品のセッションで、tick 関数を 1 tick に 1 回動かす。3 つの方式を順番に測り、計時は runTick の外側だけにする。 */
function session({name, ticks, warmup, entities, id}: {name: string; ticks: number; warmup: number; entities: number; id: number}) {
  const overworld = dimension();
  for (const entity of overworld.getEntities()) entity.remove();
  overworld.runCommand("gamerule domobspawning false");
  overworld.runCommand("fill 0 -60 0 15 -60 15 stone");
  overworld.runCommand("fill 0 -59 0 20 -56 15 air");
  for (const objective of world.scoreboard.getObjectives()) world.scoreboard.removeObjective(objective);
  for (let i = 0; i < entities; i++) {
    const entity = overworld.spawnEntity("minecraft:armor_stand", {x: i % 14 + .5, y: -59, z: Math.floor(i / 14) + .5});
    for (const tag of entityTags(i)) entity.addTag(tag);
  }
  const native = new Map<string, string>(nativeCommands), state = new RuntimeState();
  initialize(state);
  loadDatapacks(state, packs);
  state.functionTags.set("minecraft:tick", [`bench:${name}`]);
  const runtime = new RuntimeSession(state, source => {
    const command = native.get(source);
    return command === undefined ? undefined : {command, completion: "synchronous"};
  }, {blockStates, failUndelegated: true, continueOnUnsupported: true, rewriteNative: true, warn: message => { warnings.push(message); }});
  const warnings: string[] = [], host = state.host!, used: number[] = [];
  host.executionCharged = instructions => { used.push(instructions); };
  projectAllScores(state);
  const samples: Record<Mode, number[]> = {interpreted: [], generated: [], closure: []}, instructions: Record<Mode, number[]> = {interpreted: [], generated: [], closure: []};
  let tick = 0;
  const handle = system.runInterval(() => {
    const mode = modes[tick % modes.length]!;
    useMode(mode);
    used.length = 0;
    const start = Date.now();
    let error: string | undefined;
    try { runTick(runtime); } catch (thrown) { error = String(thrown); }
    const took = Date.now() - start;
    if (tick >= warmup * modes.length) { samples[mode].push(took); instructions[mode].push(used.reduce((a, b) => a + b, 0)); }
    tick++;
    if (!error && tick < (warmup + ticks) * modes.length) return;
    system.clearRun(handle);
    const scores = [...state.scores.objectives].map(([objective, values]) => [objective, [...values].filter(([holder]) => holder.startsWith("#")).sort()]);
    answer(id, {error, samples, instructions, scores, warnings, block: overworld.getBlock({x: 20, y: -59, z: 0})?.typeId});
  }, 1);
}

system.afterEvents.scriptEventReceive.subscribe(event => {
  if (event.id !== "je2be:generated") return;
  const request = JSON.parse(event.message) as {id: number; op: string};
  // 1 回の計測を 1 tick に収め、続けて走らせない。
  system.run(() => {
    try {
      if (request.op === "stub") answer(request.id, stub(request as never));
      else if (request.op === "first") answer(request.id, first(request as never));
      else if (request.op === "stopped") answer(request.id, stopped(request as never));
      else if (request.op === "deepest") answer(request.id, deepest(request as never));
      else if (request.op === "session") session(request as never);
      else if (request.op === "eval") {
        // 実行時に IR から生成できるか。パックの形式を変えずに済む案の可否になる。
        let evaluated: string;
        try { evaluated = String(new Function("return 1+1")()); } catch (error) { evaluated = String(error); }
        answer(request.id, {evaluated});
      } else throw Error(`unknown op: ${request.op}`);
    } catch (error) { answer(request.id, {error: String(error)}); }
  });
});
