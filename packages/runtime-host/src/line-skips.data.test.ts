import { beforeEach, expect, it, vi } from "vitest";

type Fake = {id: string; typeId: string; tags: Set<string>; location: {x: number; y: number; z: number}; dimension: {id: string}; isValid: boolean; [key: string]: unknown};
const fake = vi.hoisted(() => ({entities: [] as unknown[], commands: [] as string[], block: "stone"}));
vi.mock("@minecraft/server", () => {
  const live = () => fake.entities as Fake[];
  const chosen = (command: string) => { const tags = [...command.slice(command.lastIndexOf("@e")).matchAll(/tag=(\w+)/g)].map(([, tag]) => tag!); return live().filter(e => tags.length && tags.every(tag => e.tags.has(tag))); };
  // The few commands that the lines below delegate.
  const runCommand = (command: string) => {
    fake.commands.push(command);
    const run = command.slice(command.lastIndexOf(" run ") + 5);
    if (run.startsWith("kill")) { const gone = chosen(run); fake.entities = live().filter(e => !gone.includes(e)); return {successCount: gone.length}; }
    if (run.startsWith("setblock")) { fake.block = run.includes("dirt") ? "dirt" : "stone"; return {successCount: 1}; }
    return {successCount: 1};
  };
  Object.assign(fake, {runCommand});
  return {
    DisplaySlotId: {Sidebar: "Sidebar", List: "List", BelowName: "BelowName"}, ScoreboardIdentityType: {}, GameMode: {}, EquipmentSlot: {}, BlockPermutation: {},
    system: {currentTick: 0},
    world: {
      getDefaultSpawnLocation: () => ({x: 0, y: 0, z: 0}), getPlayers: () => [], getAllPlayers: () => [],
      scoreboard: {getObjectiveAtDisplaySlot: () => undefined, clearObjectiveAtDisplaySlot: () => undefined,
        getObjective: (id: string) => ({id, getParticipants: () => [], getScores: () => [], getScore: () => undefined, setScore: () => {}, addScore: () => {}, removeParticipant: () => true})},
      getEntity: (id: string) => live().find(e => e.id === id),
      getDimension: (id: string) => ({id: `minecraft:${id}`, isChunkLoaded: () => true, runCommand,
        getBlock: () => ({typeId: `minecraft:${fake.block}`, matches: (name: string) => name.replace("minecraft:", "") === fake.block, isWaterlogged: false, getComponent: () => undefined, permutation: {getAllStates: () => ({})}}),
        getEntities: ({tags = []}: {tags?: string[]} = {}) => live().filter(e => e.dimension.id === `minecraft:${id}` && tags.every(t => e.tags.has(t)))}),
    },
  };
});
// Nor scores to write to.
vi.mock("./score-projection.ts", async original => ({...await original<object>(), project: () => ({ok: true})}));
import { functionCall, RuntimeState, type Block } from "@je2be/core/host";
import { selectorParser } from "../../bridge/src/scenario/entity-nbt-selector.ts";
import { probeHooks } from "./probe-hooks.ts";
import { LineSkips, type SkipMode } from "./probe/line-skips.ts";
import { RuntimeSession } from "./host.ts";

const parse = selectorParser();
let next = 0;
const add = (...tags: string[]): Fake => {
  const own = new Set(tags), entity: Fake = {id: String(-(2 ** 32) + ++next), typeId: "je2be:marker", tags: own, isValid: true, location: {x: next, y: 0, z: 0}, dimension: {id: "minecraft:overworld", isChunkLoaded: () => true} as {id: string},
    getTags: () => [...own], addTag: (tag: string) => !own.has(tag) && !!own.add(tag), removeTag: (tag: string) => own.delete(tag), getComponent: () => undefined, getDynamicProperty: () => undefined,
    getRotation: () => ({x: 0, y: 0}), getHeadLocation: () => entity.location, runCommand: (command: string) => (fake as unknown as {runCommand(command: string): unknown}).runCommand(command)};
  fake.entities.push(entity);
  return entity;
};
beforeEach(() => { fake.entities = []; fake.commands.length = 0; fake.block = "stone"; next = 0; });

/** A world whose tick runs `t:main`. */
function world(functions: Record<string, string[]>, mode?: SkipMode) {
  const reports: string[] = [];
  let skips: LineSkips | undefined;
  const blocks = ({host}: RuntimeState) => { host!.readBlockCandidates = () => [{kind: "block", id: `minecraft:${fake.block}`, states: {}, tag: false} as Block]; };
  if (mode) probeHooks.skip = (state, roster) => { blocks(state); return skips = new LineSkips(state, {mode, list: hint => roster.select(hint), report: text => reports.push(text)}); };
  const state = new RuntimeState();
  for (const name of ["o", "p"]) state.scores.addObjective(name);
  for (const [id, lines] of Object.entries(functions)) state.functions.set(id, lines.map(line => parse(line)));
  const session = new RuntimeSession(state, command => ({command, completion: "synchronous"}));
  delete probeHooks.skip;
  if (!mode) blocks(state);
  // The fake world keeps no scores to read back.
  session.syncScores = () => {};
  const tick = () => {
    const before = {...skips?.counts};
    session.beginTick();
    try { expect(session.execute(functionCall("t:main")).status).toBe("executed"); } finally { session.endTick(); }
    return {ran: skips ? skips.counts.ran - before.ran! : 0, skipped: skips ? skips.counts.skipped - before.skipped! : 0};
  };
  const score = (name: string) => state.scores.get(name, "o");
  return {state, session, tick, score, reports, skips: () => skips!};
}
const quietTwice = (it: {tick(): {ran: number; skipped: number}}) => { it.tick(); it.tick(); return it.tick(); };

it("leaves out a call whose lines all changed nothing, and runs it again when a score it read changes", () => {
  const w = world({"t:main": ["function t:a"], "t:a": ["execute if score x o matches 1 run scoreboard players add hit o 1", "execute if score y o matches 1 run say y"]}, "skip");
  expect(quietTwice(w)).toEqual({ran: 0, skipped: 1});
  w.state.scores.set("x", "o", 1);
  // The other line of the function still did not change.
  expect(w.tick()).toEqual({ran: 2, skipped: 1});
  expect(w.score("hit")).toBe(1);
  // A line that changes something runs in every tick.
  w.tick();
  expect(w.score("hit")).toBe(2);
});

it("sees a change made earlier in the same tick, and one that is taken back later", () => {
  const w = world({"t:main": ["execute if score x o matches 1 run scoreboard players add hit o 1", "scoreboard players set x o 1", "execute if score x o matches 1 run scoreboard players add late o 1", "scoreboard players set x o 0"]}, "skip");
  for (let i = 0; i < 4; i++) w.tick();
  expect([w.score("hit"), w.score("late")]).toEqual([undefined, 4]);
});

it("does not leave out messages, times and random values, except behind a condition that stops them", () => {
  const w = world({"t:main": ["say a", "execute if score x o matches 1 run say b", "execute store result score t o run random value 1..100000", "execute store result score g o run time query gametime"]}, "skip");
  expect(quietTwice(w)).toEqual({ran: 3, skipped: 1});
  expect(fake.commands).toHaveLength(3);
});

it("follows storage by its top-level keys, also through a store before the called lines end", () => {
  const w = world({"t:main": ["data modify storage s:s a set value 1", "execute if data storage s:s {a:1} run scoreboard players set whole o 1", "execute if data storage s:s b run scoreboard players add b o 1",
    "execute store result storage s:s c int 1 run scoreboard players get x o", "execute if data storage s:s {c:2} run scoreboard players add c o 1"]}, "skip");
  w.state.scores.set("x", "o", 1);
  expect(quietTwice(w)).toMatchObject({skipped: 4});
  w.state.scores.set("x", "o", 2);
  w.tick();
  expect([w.score("c"), w.score("b"), w.score("whole")]).toEqual([1, undefined, 1]);
  (w.state.storage.writable("s:s")).value.set("b", {type: "int", value: 1});
  w.tick();
  expect(w.score("b")).toBe(1);
});

it("compares positions, tags, entities and blocks that changed between ticks", () => {
  const w = world({"t:main": ["execute if entity @e[tag=a,x=0,y=0,z=0,distance=..5] run scoreboard players add near o 1", "execute if entity @e[tag=b] run scoreboard players add b o 1",
    "execute as @e[tag=a] if entity @s[tag=c] run scoreboard players add c o 1", "execute if block 0 0 0 minecraft:dirt run scoreboard players add dirt o 1"]}, "skip");
  const entity = add("a");
  entity.location = {x: 50, y: 0, z: 0};
  expect(quietTwice(w)).toEqual({ran: 0, skipped: 4});
  entity.location = {x: 3, y: 0, z: 0};
  expect(w.tick()).toEqual({ran: 1, skipped: 3});
  entity.tags.add("c");
  w.tick();
  add("b");
  w.tick();
  fake.block = "dirt";
  w.tick();
  expect(["near", "c", "b", "dirt"].map(w.score)).toEqual([4, 3, 2, 1]);
});

it("keeps the lines that ask for other tags when one is added and removed", () => {
  add("a"); add("b");
  const w = world({"t:main": ["tag @e[tag=a] add t", "execute if entity @e[tag=b,tag=none] run say x", "execute if entity @e[tag=t,tag=b] run say y", "tag @e[tag=t] remove t", "tag @e[tag=none] add t", "kill @e[tag=none]"]}, "skip");
  expect(quietTwice(w)).toEqual({ran: 2, skipped: 4});
  expect(fake.commands).toEqual([]);
});

it("runs the lines of a macro every time but leaves out a call of it that changed nothing", () => {
  const w = world({"t:main": ["function t:m with storage s:s"], "t:m": ["execute if score x o matches 1 run say m"]}, "skip");
  w.state.storage.writable("s:s");
  expect(quietTwice(w)).toEqual({ran: 0, skipped: 1});
});

it("reports a line whose kept outcome is old when checking, and changes nothing else", () => {
  const w = world({"t:main": ["execute if score x o matches 1 run scoreboard players add hit o 1"]}, "check");
  expect(quietTwice(w)).toEqual({ran: 1, skipped: 1});
  expect(w.reports).toEqual([]);
  // Behind the back of the runtime.
  (w.state.scores.objectives.get("o") as Map<string, number>).set("x", 1);
  w.tick();
  expect(w.score("hit")).toBe(1);
  expect(w.skips().counts.mismatches).toBe(1);
  expect(w.reports[0]).toMatch(/^execute if score x o matches 1 .* as server: kept .*condition failed.*, ran .*, changed something \(score\)/);
});

/** Functions out of lines that read and write a few shared things. */
function randomFunctions(random: () => number): Record<string, string[]> {
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
  const holder = () => pick(["x", "y", "z", "@s"]), tag = () => pick(["a", "b", "c", "d"]), key = () => pick(["k", "l", "m"]), n = () => pick([0, 1, 2]);
  const select = () => pick([`@e[tag=${tag()}]`, `@e[tag=${tag()},tag=!${tag()}]`, `@e[tag=${tag()},limit=1]`, `@s[tag=${tag()}]`, `@e[tag=${tag()},scores={o=${n()}}]`, `@e[tag=${tag()},distance=..${pick([2, 4])}]`]);
  const condition = () => pick([() => `if score ${holder()} o matches ${n()}`, () => `unless score x o = ${holder()} p`, () => `if entity ${select()}`, () => `unless entity ${select()}`, () => `if data storage s:s ${key()}`,
    () => `if data storage s:s {${key()}:${n()}}`, () => `if block 0 0 0 minecraft:${pick(["dirt", "stone"])}`, () => `if data storage s:s ${key()}.${key()}`])();
  const command = (deeper: string[]) => pick([() => `scoreboard players set ${holder()} o ${n()}`, () => `scoreboard players operation ${holder()} o = ${holder()} p`, () => `scoreboard players add y p 1`, () => `scoreboard players reset ${holder()} o`,
    () => `tag ${select()} add ${tag()}`, () => `tag ${select()} remove ${tag()}`, () => `data modify storage s:s ${key()} set value ${n()}`, () => `data remove storage s:s ${key()}`, () => `data modify storage s:s ${key()} set from storage s:s ${key()}`,
    () => `data merge storage s:s {${key()}:{${key()}:${n()}}}`, () => `kill @e[tag=d,tag=c]`, () => `setblock 0 0 0 minecraft:${pick(["dirt", "stone"])}`, () => `return ${n()}`, ...deeper.map(id => () => `function ${id}`), ...deeper.map(id => () => `function ${id}`)])();
  const line = (deeper: string[]) => {
    let steps = "";
    if (random() < 0.3) steps += pick([` as @e[tag=${tag()}]`, ` as @e[tag=${tag()}] at @s`]);
    if (random() < 0.15) steps += pick([` store result score ${holder()} o`, ` store success storage s:s ${key()} int 1`]);
    for (let i = random() < 0.8 ? 1 + Math.floor(random() * 2) : 0; i; i--) steps += ` ${condition()}`;
    return `${steps ? `execute${steps} run ` : ""}${command(deeper)}`;
  };
  const lines = (count: number, deeper: string[]) => Array.from({length: count}, () => line(deeper));
  return {"t:main": [...lines(4, ["t:a", "t:b"]), "function t:a", "function t:b"], "t:a": lines(5, ["t:b", "t:c"]), "t:b": lines(4, ["t:c"]), "t:c": lines(3, [])};
}
const seeded = (seed: number) => () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };

it("gives the same scores, storage, tags and blocks as running every line, for random functions and changes between ticks", () => {
  let skipped = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const functions = randomFunctions(seeded(seed));
    const play = (mode?: SkipMode) => {
      fake.entities = []; fake.block = "stone"; next = 0;
      const random = seeded(seed + 1000), w = world(functions, mode), tags = ["a", "b", "c", "d"], history: unknown[] = [];
      for (let i = 0; i < 6; i++) add(...tags.filter(() => random() < 0.4));
      for (let tick = 0; tick < 12; tick++) {
        w.tick();
        history.push([tick, [...w.state.scores.objectives].map(([id, scores]) => [id, [...scores].sort()]), JSON.stringify(w.state.storage.values.get("s:s"), (_, v: unknown) => v instanceof Map ? [...v].sort() : v), fake.block,
          (fake.entities as Fake[]).map(e => [e.id, [...e.tags].sort()])]);
        // What Bedrock and players do between ticks.
        const entity = (fake.entities as Fake[])[Math.floor(random() * 6)], what = random();
        if (what < 0.15) entity?.tags.add("c"); else if (what < 0.3) entity?.tags.delete("a"); else if (what < 0.45) add("a", "b");
        else if (what < 0.55 && entity) entity.location = {...entity.location, x: 1 + random() * 4}; else if (what < 0.65) w.state.scores.set("x", "o", 1); else if (what < 0.7) fake.block = "dirt";
      }
      if (mode === "check") expect(w.reports, `seed ${seed}`).toEqual([]);
      if (mode === "skip") skipped += w.skips().counts.skipped;
      return history;
    };
    const all = play();
    expect(play("skip"), `seed ${seed}\n${JSON.stringify(functions, null, 1)}`).toEqual(all);
    expect(play("check"), `seed ${seed}`).toEqual(all);
  }
  expect(skipped).toBeGreaterThan(5_000);
}, 60_000);
