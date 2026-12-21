import { expect, it } from "vitest";
import { naturalBabyState, startsAsBaby } from "./babies.ts";
import { parseSnbt } from "../../command/snbt.ts";
import type { NbtCompound } from "../../nbt/nbt.ts";
import { prepareEntityInitialState } from "./initial-state.ts";

const prepare = (type: string, source: string) => prepareEntityInitialState(`minecraft:${type}`, parseSnbt(source) as NbtCompound);
it("reads Age and IsBaby on the types that have them (#1029)", () => {
  expect(prepare("wolf", "{Age:-32768}")).toEqual({state: {age: -32768}, issues: []});
  expect(prepare("cow", "{Age:-0.5f}").state).toEqual({age: -1});
  expect(prepare("cow", "{Age:0}").state).toEqual({});
  expect(prepare("cow", "{Age:\"x\",IsBaby:1b}")).toEqual({state: {}, issues: []});
  expect(prepare("zombie", "{IsBaby:1b,Age:-5}")).toEqual({state: {baby: true}, issues: []});
  expect(prepare("zombie", "{IsBaby:0b}").state).toEqual({});
  expect(prepare("tadpole", "{Age:5}")).toEqual({state: {}, issues: [{field: "Age", reason: "Age: Bedrock cannot give this type an age"}]});
});
it("starts as a baby below 0 or when flagged", () => {
  expect([{}, {age: 5}, {age: -1}, {baby: true as const}].map(startsAsBaby)).toEqual([false, false, true, true]);
});
it("follows Java's chances for a summon without NBT", () => {
  expect(naturalBabyState("minecraft:cow", () => 0)).toEqual({});
  expect([0.19, 0.2].map(value => naturalBabyState("minecraft:hoglin", () => value))).toEqual([{age: -24000}, {}]);
  expect(naturalBabyState("minecraft:piglin", () => 0)).toEqual({baby: true});
  expect(naturalBabyState("minecraft:zombie", () => 0)).toBeUndefined();
});
