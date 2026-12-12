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
  const state = new RuntimeState({
    entities: () => [entity("a", 1), entity("b", 2), entity("c", 3), entity("d", 9, {dimension: "minecraft:the_nether", rotation: [90, 15]})],
    readBlock: () => undefined,
    readEntityField: id => id === "d" ? {} : {value: nbt.byte(1)},
    runNative: (_command, context, source) => {
      calls.push({source, context});
      return unchanged.includes(context.executor!) ? {success: false, error: "native command failed"} : {success: true, result: 1};
    },
  });
  const run = (line: string, context: Partial<ExecutionContext> = {}) =>
    executeCommand(state, parse(line), undefined, {...defaultExecutionContext(), ...context});
  return {calls, run};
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
  expect(last()).toEqual({...overworld, source: "teleport @s ~ ~ ~ facing 10.000000 5.000000 15.000000", executor: "a", position: [10, 6, 10]});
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

it.each([
  [`tag @e[${still}] add hit`, true],
  ["tag @e[predicate=probe:cow] remove hit", true],
  ["effect clear @e[type=#minecraft:skeletons]", true],
  ["tp @s @e[predicate=probe:cow,limit=1]", true],
  // BE has a form for these selectors.
  ["tag @e[tag=a] add hit", false],
  ["tp @s @e[tag=a,limit=1]", false],
  // One result over all targets, a turn toward a moving entity, and an effect BE lacks are not decomposed.
  [`tag @e[${still}] list`, false],
  [`tp @e[${still}] 0 0 0 facing entity @p`, false],
  [`effect give @e[${still}] minecraft:luck`, false],
] as const)("%s is decomposed by the runtime: %s", (line, expected) => {
  expect(evaluatesInRuntime(parse(line))).toBe(expected);
});
