import { expect, it } from "vitest";
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import { RuntimeState, executeCommand } from "../../runtime/command.ts";
import type { RuntimeEntity } from "../../runtime/context.ts";
import { attributeRuntime } from "./command.ts";
import { JAVA_ATTRIBUTES } from "./java-attributes.ts";
import { attributeLoss, attributeSupport } from "./loss.ts";
import { armorFactor, attributeValue, damageBeforeArmor, defaultBase, spawnBase, type AttributeId, type AttributeModifiers, type EntityAttributes } from "./value.ts";

const literal = (name: string): ParsedNode => ({kind: "literal", name, start: 0, end: 0});
const argument = (name: string, value: unknown): ParsedNode => ({kind: "argument", name, start: 0, end: 0, value} as ParsedNode);
const resource = (name: string, id: string) => argument(name, {kind: "resource", id, tag: false});
const number = (name: string, value: number) => argument(name, {kind: "number", value});
const line = (id: string, ...nodes: ParsedNode[]): CommandIR => ({source: "attribute", context: [], command: {name: "attribute", nodes: [
  argument("target", {kind: "selector", selector: {variable: "e", arguments: []}}), resource("attribute", `minecraft:${id}`), ...nodes,
]}});
const get = (...scale: number[]) => [literal("get"), ...scale.map(value => number("scale", value))];
const set = (value: number) => [literal("base"), literal("set"), number("value", value)];
const add = (id: string, value: number, operation = "add_value") => [literal("modifier"), literal("add"), resource("id", id), number("value", value), literal(operation)];

function world(type = "minecraft:cow", ambient: Partial<Record<AttributeId, AttributeModifiers>> = {}, nativeMaxHealth?: number) {
  let attributes: EntityAttributes = {};
  const entity: RuntimeEntity = {id: "e", type, tags: [], dimension: "minecraft:overworld", position: [0, 0, 0], rotation: [0, 0], eyeHeight: 1};
  const state = new RuntimeState({
    entities: () => [entity], readBlock: () => undefined,
    readEntityAttributes: () => ({attributes, ambient: id => ambient[id] ?? {}, nativeMaxHealth}),
    writeEntityAttribute: (_, id, record) => {
      const {[id]: __, ...rest} = attributes;
      attributes = record ? {...rest, [id]: record} : rest;
      return {success: true, result: 1};
    },
  });
  return {run: (id: string, ...nodes: ParsedNode[]) => executeCommand(state, line(id, ...nodes)), held: () => attributes};
}

it("forgets an attribute that no longer differs from the entity's own", () => {
  const {run, held} = world();
  run("max_health", ...set(12));
  run("max_health", ...add("a:b", 1));
  expect(held()).toEqual({max_health: {base: 12, modifiers: {"a:b": {amount: 1, operation: "add_value"}}}});
  run("max_health", literal("base"), literal("reset"));
  expect(held()).toEqual({max_health: {modifiers: {"a:b": {amount: 1, operation: "add_value"}}}});
  run("max_health", literal("modifier"), literal("remove"), resource("id", "a:b"));
  expect(held()).toEqual({});
});

it("stands Bedrock's own maximum for the health a horse draws, until it is reset to Java's default", () => {
  const {run} = world("minecraft:horse", {}, 26);
  expect(run("max_health", ...get())).toEqual({success: true, result: 26});
  run("max_health", literal("base"), literal("reset"));
  expect(run("max_health", ...get())).toEqual({success: true, result: 53});
});

it("does not take the modifiers of effects away", () => {
  const {run} = world("minecraft:cow", {movement_speed: {"minecraft:effect.speed": {amount: 0.2, operation: "add_multiplied_total"}}});
  expect(run("movement_speed", ...get(1000))).toEqual({success: true, result: 240});
  expect(run("movement_speed", ...add("minecraft:effect.speed", 1))).toMatchObject({success: false});
  expect(run("movement_speed", literal("modifier"), literal("remove"), resource("id", "minecraft:effect.speed"))).toMatchObject({success: false});
});

it("adds, then multiplies the base, then the total, within the range", () => {
  const modifiers: AttributeModifiers = {
    a: {amount: 0.5, operation: "add_multiplied_total"}, b: {amount: 0.5, operation: "add_multiplied_base"}, c: {amount: 2, operation: "add_value"},
    d: {amount: 0.25, operation: "add_multiplied_base"}, e: {amount: 0.5, operation: "add_multiplied_total"},
  };
  // Java 26.3 printed this value for the same modifiers (poc/attribute-command/results.java.json).
  expect(attributeValue("max_health", 12.7, modifiers)).toBeCloseTo(57.88125, 10);
  expect(attributeValue("max_health", -5)).toBe(1);
  expect(attributeValue("max_health", 5000)).toBe(1024);
});

it("knows which types have an attribute", () => {
  expect(defaultBase("minecraft:cow", "luck")).toBeUndefined();
  expect(defaultBase("minecraft:item", "max_health")).toBeUndefined();
  expect(defaultBase("minecraft:player", "luck")).toBe(0);
  expect([defaultBase("minecraft:wither_skeleton", "attack_damage"), spawnBase("minecraft:wither_skeleton", "attack_damage")]).toEqual([2, 4]);
});

it("undoes and applies armor as BDS reduces damage (poc/attribute-command)", () => {
  for (const [damage, reduced] of [[8, 2.24], [10, 3], [1, 0.21]] as const) {
    expect(damage * armorFactor(damage, 20, 8)).toBeCloseTo(reduced, 6);
    expect(damageBeforeArmor(reduced, 20, 8)).toBeCloseTo(damage, 6);
  }
  expect(damageBeforeArmor(5, 0, 0)).toBe(5);
});

it("classifies all 40 attributes and warns only about what BE does not show", () => {
  expect(Object.keys(attributeSupport).sort()).toEqual(Object.keys(JAVA_ATTRIBUTES).sort());
  expect(Object.keys(attributeSupport)).toHaveLength(40);
  for (const [id, support] of Object.entries(attributeSupport)) {
    const raised = attributeLoss(id as AttributeId, {amount: 1, operation: "add_value"}), lowered = attributeLoss(id as AttributeId, {amount: -1, operation: "add_value"});
    expect([!!raised, !!lowered], id).toEqual(support.kind === "applied" ? [false, false] : support.kind === "lower" ? [true, false] : support.kind === "higher" ? [false, true] : [true, true]);
  }
  const warnings = (...nodes: ParsedNode[]) => attributeRuntime.assess({status: "parsed", ir: line("block_interaction_range", ...nodes)}).warnings;
  expect(warnings(...set(0))).toEqual([]);
  expect(warnings(...set(10))).toEqual([expect.stringMatching(/^attribute block_interaction_range: /)]);
  expect(warnings(literal("base"), literal("reset"))).toEqual([]);
});
