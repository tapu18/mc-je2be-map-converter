import { expect, it } from "vitest";
import { watchEffectGive } from "./give-result.ts";
import { RuntimeState } from "../../runtime/command.ts";
import { defaultExecutionContext, type RuntimeEntity } from "../../runtime/context.ts";
import type { EntitySelector } from "../../command/arguments.ts";

type Effect = {amplifier: number; duration: number};
const strong: Effect = {amplifier: 1, duration: 1200};

/** `given` is applied by the fake Bedrock to the listed entities; it reports one success, as BDS does. */
function give(selector: EntitySelector, before: Record<string, Effect | undefined>, given: Record<string, Effect>, options: {source?: string; effect?: string; types?: Record<string, string>; chain?: boolean} = {}) {
  const effects = new Map(Object.entries(before));
  const entities = Object.keys(before).map((id, x): RuntimeEntity => ({
    id, type: options.types?.[id] ?? "minecraft:cow", tags: [], dimension: "minecraft:overworld", position: [x, 0, 0], rotation: [0, 0], eyeHeight: 1,
  }));
  const state = new RuntimeState({
    entities: () => entities, readBlock: () => undefined, ...(options.chain && {nativeBlockConditions: true}),
    readEntityEffect: id => { const effect = effects.get(id); return effect ? {effect} : {}; },
  });
  const node = (name: string, value?: object) => ({kind: value ? "argument" : "literal", name, start: 0, end: 0, ...(value && {value})}) as never;
  const command = {name: "effect", nodes: [node("give"), node("targets", {kind: "selector", selector}), node("effect", {kind: "resource", id: options.effect ?? "minecraft:speed", tag: false})]};
  const settle = watchEffectGive(state, command, options.source ?? "execute store success score #a r run effect give", defaultExecutionContext());
  for (const [id, effect] of Object.entries(given)) effects.set(id, effect);
  return settle?.({success: true, result: 1});
}
const all: EntitySelector = {variable: "e", arguments: []};
const failure = {success: false, error: "the effect changed no entity"};

it("counts the entities whose effect changed and fails when none did (#917)", () => {
  expect(give(all, {a: undefined, b: undefined}, {a: strong, b: strong})).toEqual({success: true, result: 2});
  expect(give(all, {a: strong, b: undefined}, {b: strong})).toEqual({success: true, result: 1});
  expect(give(all, {a: strong}, {a: {...strong, duration: 2400}})).toEqual({success: true, result: 1});
  expect(give(all, {a: strong}, {})).toEqual(failure);
  // An immune target still has no effect afterwards.
  expect(give(all, {a: undefined}, {})).toEqual(failure);
});

it("counts Bedrock's own pick for a random or arbitrary limit (#917)", () => {
  const limit = {key: "limit", negated: false, value: {kind: "number", value: 1}} as never;
  expect(give({variable: "e", arguments: [limit]}, {a: strong, b: undefined}, {b: strong})).toEqual({success: true, result: 1});
});

it("counts living targets of an instant effect, which cannot be read back (#917)", () => {
  expect(give(all, {a: undefined, b: undefined}, {}, {effect: "minecraft:instant_health", types: {b: "minecraft:marker"}})).toEqual({success: true, result: 1});
});

it("reads effects only when something can observe the result (#917)", () => {
  expect(give(all, {a: strong}, {}, {source: "effect give"})).toBeUndefined();
  expect(give(all, {a: strong}, {}, {source: "effect give", chain: true})).toEqual(failure);
});
