import { system, world, type Entity } from "@minecraft/server";
import { RuntimeState } from "../../packages/core/src/runtime/command.ts";
import { loadDatapacks, type Datapacks } from "../../packages/core/src/runtime/datapacks.ts";
import { nbt } from "../../packages/core/src/nbt/nbt.ts";
import { RuntimeSession } from "../../packages/runtime-host/src/host.ts";
import { runTick } from "../../packages/runtime-host/src/loop.ts";
import { projectAllScores } from "../../packages/runtime-host/src/holders.ts";
import { lineTracer } from "../../packages/runtime-host/src/probe/unchanged-lines.ts";
import { datapacks, nativeCommands, blockStates } from "../function-tick-cost/fixture.js";

type Config = {id: string; functions: string[]; entities: number; ticks: number; trace: boolean};
const dimension = () => world.getDimension("overworld");
const reply = (mark: string, body: object) => console.warn(`${mark} ${JSON.stringify(body)}`);

function run(config: Config): void {
  const overworld = dimension();
  for (const entity of overworld.getEntities()) entity.remove();
  overworld.runCommand("gamerule domobspawning false");
  overworld.runCommand("fill 0 -60 0 15 -60 15 stone");
  overworld.runCommand("fill 0 -59 0 15 -56 15 air");
  for (const objective of world.scoreboard.getObjectives()) world.scoreboard.removeObjective(objective);
  const state = new RuntimeState();
  state.scores.addObjective("bench");
  for (const [holder, value] of [["#value", 0], ["#one", 1], ["#gate", 0], ["#zero", 0]] as const) state.scores.set(holder, "bench", value);
  state.storage.values.set("bench:state", nbt.compound({value: nbt.int(1)}));
  for (let i = 0; i < config.entities; i++) {
    const entity = overworld.spawnEntity("minecraft:armor_stand", {x: i % 14 + .5, y: -59, z: Math.floor(i / 14) + .5});
    entity.addTag("bench");
    entity.addTag(i ? "still" : "moving");
  }
  loadDatapacks(state, datapacks as Datapacks);
  state.functionTags.set("minecraft:tick", config.functions);
  const native = new Map<string, string>(nativeCommands);
  const session = new RuntimeSession(state, source => {
    const command = native.get(source);
    return command === undefined ? undefined : {command, completion: "synchronous"};
  }, {blockStates});
  projectAllScores(state);
  const tracer = config.trace ? lineTracer(session, config.ticks) : undefined, times: number[] = [];
  const handle = system.runInterval(() => {
    try {
      const start = Date.now();
      tracer?.start(start);
      runTick(session);
      tracer?.end();
      times.push(Date.now() - start);
      if (times.length <= (tracer ? 2 : 1) * config.ticks) return;
      system.clearRun(handle);
      delete (globalThis as {je2beLines?: unknown}).je2beLines;
      reply("UNCHANGED_DONE", {id: config.id, times: times.slice(1), unchanged: tracer?.result()});
    } catch (error) { system.clearRun(handle); console.error(`UNCHANGED_ERROR ${String(error)}`); }
  }, 1);
}

/** Which Script API events follow a change that a function line could read. One change at a time, a few ticks apart. */
async function events(id: string): Promise<void> {
  const seen: Record<string, string[]> = {};
  let step: string | undefined;
  const handles = Object.entries(world.afterEvents as unknown as Record<string, {subscribe(callback: () => void): unknown}>);
  const names = new Set([...Object.getOwnPropertyNames(Object.getPrototypeOf(world.afterEvents)), ...handles.map(([name]) => name)]), subscribed: string[] = [];
  for (const name of names) {
    try {
      (world.afterEvents as unknown as Record<string, {subscribe(callback: () => void): unknown}>)[name]!.subscribe(() => { if (step !== undefined && !seen[step]!.includes(name)) seen[step]!.push(name); });
      subscribed.push(name);
    } catch { /* the constructor, or an event that needs options */ }
  }
  const overworld = dimension(), at = {x: 8.5, y: -59, z: 8.5};
  overworld.runCommand("fill 0 -60 0 15 -60 15 stone");
  let stand!: Entity, item!: Entity, before = "";
  const changed: Record<string, boolean> = {};
  const place = () => JSON.stringify([item.location, stand.location, stand.getRotation(), stand.getTags(), overworld.getBlock({x: 2, y: -59, z: 2})?.typeId, overworld.getBlock({x: 4, y: -58, z: 4})?.typeId, world.scoreboard.getObjective("probe")?.getScores().length]);
  const setup: Record<string, () => void> = {
    "physics: an entity falls": () => { item.teleport({x: 5.5, y: -50, z: 8.5}); },
    "a block falls after its support goes": () => { overworld.runCommand("setblock 4 -59 4 stone"); overworld.runCommand("setblock 4 -58 4 sand"); },
  };
  const steps: Record<string, () => void> = {
    spawn: () => { stand = overworld.spawnEntity("minecraft:armor_stand", at); item = overworld.spawnEntity("minecraft:armor_stand", {x: 5.5, y: -59, z: 8.5}); },
    "nothing": () => {},
    "physics: an entity falls": () => {},
    "tp by a command": () => { overworld.runCommand("tp @e[type=armor_stand,x=8.5,y=-59,z=8.5,r=1] 9.5 -59 9.5"); },
    "tag by a command": () => { stand.runCommand("tag @s add probe"); },
    "setblock by a command": () => { overworld.runCommand("setblock 2 -59 2 stone"); },
    "a block falls after its support goes": () => { overworld.runCommand("setblock 4 -59 4 air"); },
    "score by a command": () => { overworld.runCommand("scoreboard objectives add probe dummy"); overworld.runCommand("scoreboard players set #x probe 1"); },
    remove: () => { stand.remove(); },
  };
  for (const [name, change] of Object.entries(steps)) {
    if (setup[name]) { setup[name](); await system.waitTicks(1); }
    seen[step = name] = [];
    if (name !== "spawn") before = place();
    change();
    await system.waitTicks(name.startsWith("physics") ? 5 : 10);
    if (name !== "spawn" && name !== "remove") changed[name] = place() !== before;
    step = undefined;
    await system.waitTicks(2);
  }
  reply("UNCHANGED_EVENTS", {id, seen, changed, subscribed: subscribed.length});
}

system.afterEvents.scriptEventReceive.subscribe(event => {
  if (event.id === "je2be:unchanged") {
    try { run(JSON.parse(event.message) as Config); } catch (error) { console.error(`UNCHANGED_ERROR ${String(error)}`); }
  }
  if (event.id === "je2be:events") events(event.message).catch((error: unknown) => console.error(`UNCHANGED_ERROR ${String(error)}`));
});
