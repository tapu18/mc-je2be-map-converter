import { defaultExecutionContext, evaluatesInRuntime, executeCommand, nbt, RuntimeState, type ExecutionContext, type RuntimeEntity } from "@je2be/core";
import { expect, it } from "vitest";
import { selectorParser } from "./scenario/entity-nbt-selector.ts";

const parse = selectorParser();
const entity = (id: string, x: number, more: Partial<RuntimeEntity> = {}): RuntimeEntity => ({
  id, type: "minecraft:armor_stand", tags: [], dimension: "minecraft:overworld", position: [x, 0, 0], rotation: [0, 0], eyeHeight: 1.7, ...more,
});
const still = "nbt={NoGravity:1b}";

/** Stands `a`–`c` have no gravity, `d` has. `unchanged` lists the entities BE reports as unchanged. */
function host(unchanged: string[] = []) {
  const calls: {source: string; context: ExecutionContext}[] = [];
  const turns: {id: string; rotation: number[] | undefined}[] = [];
  const state = new RuntimeState({
    entities: () => [entity("a", 1), entity("b", 2), entity("c", 3), entity("d", 9, {dimension: "minecraft:the_nether", rotation: [90, 15]})],
    readBlock: () => undefined,
    readEntityField: id => id === "d" ? {} : {value: nbt.byte(1)},
    shuffle: entities => { entities.reverse(); },
    writeEntityTransform: (id, {rotation}) => { turns.push({id, rotation: rotation?.map(v => Math.round(v * 1000) / 1000 || 0)}); return {success: true, result: 1}; },
    runNative: (_command, context, source) => {
      calls.push({source, context});
      return unchanged.includes(context.executor!) ? {success: false, error: "native command failed"} : {success: true, result: 1};
    },
  });
  const run = (line: string, context: Partial<ExecutionContext> = {}) =>
    executeCommand(state, parse(line), undefined, {...defaultExecutionContext(), ...context});
  return {calls, turns, run};
}

it("delegates one @s command per selected entity and counts the changed ones (#608)", () => {
  const {calls, run} = host(["b"]);
  expect(run(`tag @e[${still}] add hit`)).toEqual({success: true, result: 2});
  expect(calls.map(({source, context}) => [source, context.executor])).toEqual([["tag @s add hit", "a"], ["tag @s add hit", "b"], ["tag @s add hit", "c"]]);
  calls.length = 0;
  // The last target's failure does not hide an earlier success, and the selector's own order and limit apply.
  expect(run(`execute positioned 3 0 0 run effect give @e[${still},sort=nearest,limit=2] minecraft:speed 10 1 true`)).toEqual({success: true, result: 1});
  expect(calls.map(({source, context}) => [source, context.executor, context.position[0]])).toEqual([
    ["effect give @s minecraft:speed 10 1 true", "c", 3.5], ["effect give @s minecraft:speed 10 1 true", "b", 3.5],
  ]);
});

it("fails without a target or when no target changed (#608)", () => {
  const {calls, run} = host(["a", "b", "c"]);
  expect(run(`tag @e[type=cow,${still}] add hit`)).toEqual({success: false, error: "no entity was found"});
  expect(calls).toEqual([]);
  expect(run(`tag @e[${still}] remove hit`)).toEqual({success: false, error: "native command failed"});
  expect(calls).toHaveLength(3);
});

it("resolves a tp destination once from the command's source (#608)", () => {
  const {calls, run} = host();
  const last = () => {
    const {source, context: {executor, position, rotation, dimension}} = calls.at(-1)!;
    return {source, executor, position: position.map(v => Math.round(v * 1000) / 1000), rotation, dimension};
  };
  const overworld = {dimension: "minecraft:overworld", rotation: [90, 0]};
  const source = {position: [10, 5, 10] as [number, number, number], rotation: [90, 0] as [number, number], executor: "d"};
  expect(run(`tp @e[${still},limit=1] 5 6 7.25`, source)).toEqual({success: true, result: 1});
  expect(last()).toEqual({...overworld, source: "tp @s ~ ~ ~", executor: "a", position: [5.5, 6, 7.25]});
  run(`tp @e[${still},limit=1] ^ ^ ^2 ~10 20`, source);
  expect(last()).toEqual({...overworld, source: "tp @s ~ ~ ~ 100.000000 20.000000", executor: "a", position: [8, 5, 10]});
  run(`teleport @e[${still},limit=1] ~ ~1 ~ facing ~ ~ ~5`, source);
  expect(last()).toEqual({...overworld, source: "teleport @s ~ ~ ~ 0.000000 11.309932", executor: "a", position: [10, 6, 10]});
  // An entity destination supplies its dimension and rotation; `tp <destination>` moves the executor.
  expect(run(`tp @e[${still}] @e[nbt=!{NoGravity:1b},limit=1]`)).toEqual({success: true, result: 3});
  expect(last()).toEqual({source: "tp @s ~ ~ ~ 90.000000 15.000000", executor: "c", position: [9, 0, 0], rotation: [90, 15], dimension: "minecraft:the_nether"});
  run(`tp @e[${still},limit=1]`, source);
  expect(last()).toMatchObject({executor: "d", position: [1, 0, 0]});
  const count = calls.length;
  expect(run(`tp @e[${still}] @e[type=cow,limit=1]`)).toEqual({success: false, error: "no entity was found"});
  expect(run(`tp @e[${still},limit=1]`)).toEqual({success: false, error: "no entity was found"});
  expect(calls).toHaveLength(count);
});

it("rotates one entity from its own feet or eyes (#948)", () => {
  const {calls, turns, run} = host();
  const source = {position: [50, 50, 50] as [number, number, number], rotation: [90, 10] as [number, number], executor: "a"};
  const turn = (line: string, context: Partial<ExecutionContext> = source) => { expect(run(line, context)).toEqual({success: true, result: 1}); return turns.at(-1); };
  expect(turn("rotate @s 400 120")).toEqual({id: "a", rotation: [400, 90]});
  expect(turn("rotate @s ~5 ~-20")).toEqual({id: "a", rotation: [95, -10]});
  // The entity stands at 1 0 0; the source's position matters only to relative coordinates.
  expect(turn("rotate @s facing 1.0 1.0 1.0")).toEqual({id: "a", rotation: [0, -45]});
  expect(turn("rotate @s facing 1.0 1.7 1.0", {...source, anchor: "eyes"})).toEqual({id: "a", rotation: [0, 0]});
  expect(turn(`rotate @s facing entity @e[${still},sort=furthest,limit=1]`, {...source, position: [0, 0, 0]})).toEqual({id: "a", rotation: [-90, 0]});
  expect(turn(`rotate @s facing entity @e[${still},sort=furthest,limit=1] eyes`, {...source, position: [0, 0, 0]})!.rotation![1]).toBeCloseTo(-40.365, 3);
  const count = turns.length;
  expect(run("rotate @e[type=cow,limit=1] 0 0")).toEqual({success: false, error: "no entity was found"});
  expect(run("rotate @e[limit=1] facing entity @e[type=cow,limit=1]")).toEqual({success: false, error: "no entity was found"});
  expect(turns).toHaveLength(count);
  expect(calls).toEqual([]);
});

it("turns each tp target toward an entity after the move, and holds the rotation (#948)", () => {
  const {calls, turns, run} = host();
  const context = {position: [1, 0, 5] as [number, number, number]};
  // `a` stays at 1 0 0 while it is faced; every target looks at its eyes from the feet.
  expect(run("tp @e[type=armor_stand,nbt={NoGravity:1b},sort=random,limit=2] ~ ~ ~ facing entity @e[type=armor_stand,limit=1] eyes", context)).toEqual({success: true, result: 2});
  expect(calls.map(call => [call.context.executor, call.source])).toEqual([["c", "tp @s ~ ~ ~ -180.000000 -18.778033"], ["b", "tp @s ~ ~ ~ -180.000000 -18.778033"]]);
  expect(turns).toEqual([{id: "c", rotation: [-180, -18.778]}, {id: "b", rotation: [-180, -18.778]}]);
  calls.length = 0;
  // Once the faced entity has moved, it is at the destination: straight up to its eyes.
  run(`tp @e[${still}] ~ ~ ~ facing entity @e[limit=1] eyes`, context);
  expect(calls.map(call => call.source)).toEqual(Array(3).fill("tp @s ~ ~ ~ -90.000000 -90.000000"));
  const count = calls.length;
  expect(run("tp @s 0 0 0 facing entity @e[type=cow,limit=1] eyes", {executor: "a"})).toEqual({success: false, error: "no entity was found"});
  expect(calls).toHaveLength(count);
});

it.each([
  [`tag @e[${still}] add hit`, true],
  ["tag @e[predicate=probe:cow] remove hit", true],
  ["effect clear @e[type=#minecraft:skeletons]", true],
  ["tp @s @e[predicate=probe:cow,limit=1]", true],
  // BE has a form for these selectors.
  ["tag @e[tag=a] add hit", false],
  ["tp @s @e[tag=a,limit=1]", false],
  [`tp @e[${still}] 0 0 0 facing entity @p`, true],
  [`tp @s ~ ~ ~ facing entity @p[${still}] feet`, true],
  // BE's tp cannot look from or at the eyes, but turns toward an entity (#948).
  ["tp @s ~ ~ ~ facing entity @p eyes", true],
  ["tp @s ~ ~ ~ facing entity @p feet", false],
  // BE picks at random only with @r.
  ["tag @e[tag=a,sort=random,limit=1] add hit", true],
  ["tag @e[tag=a,sort=random] add hit", false],
  ["tag @r add hit", false],
  ["tp @s @e[tag=a,sort=random,limit=1]", true],
  ["kill @e[tag=a,sort=random,limit=1]", true],
  ['tellraw @a[sort=random,limit=1] {"text":"a"}', true],
  ['tellraw @a[tag=a] {"text":"a"}', false],
  // A text that names entities would be resolved from the reader.
  ['tellraw @a[sort=random,limit=1] {"selector":"@s"}', false],
  ["rotate @s 0 0", true],
  ["rotate @s facing 0 0 0", true],
  ["rotate @s facing entity @p eyes", true],
  // One result over all targets and an effect BE lacks are not decomposed.
  [`tag @e[${still}] list`, false],
  [`effect give @e[${still}] minecraft:luck`, false],
] as const)("%s is decomposed by the runtime: %s", (line, expected) => {
  expect(evaluatesInRuntime(parse(line))).toBe(expected);
});
