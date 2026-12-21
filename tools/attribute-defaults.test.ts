import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { attributeRanges, typeDefaults } from "@je2be/core";
import { defaultBase, type AttributeId } from "../packages/core/src/features/attribute/value.ts";

const java = JSON.parse(readFileSync(new URL("../poc/attribute/results.java.json", import.meta.url), "utf8")) as {
  types: Record<string, Record<string, number>>; ranges: Record<string, {range: [number, number]}>;
};

// The tables of packages/core/src/features/attribute/defaults.ts stand for the recorded Java 26.3 values (#961).
it("holds the defaults and ranges that Java gave", () => {
  const ids = Object.keys(java.ranges) as AttributeId[];
  expect(Object.keys(attributeRanges)).toEqual(ids);
  expect(Object.fromEntries(ids.map(id => [id, [attributeRanges[id].min, attributeRanges[id].max]]))).toEqual(Object.fromEntries(ids.map(id => [id, java.ranges[id]!.range])));
  expect(Object.keys(typeDefaults)).toEqual(Object.keys(java.types));
  for (const [type, bases] of Object.entries(java.types)) {
    expect(Object.fromEntries(ids.flatMap(id => defaultBase(type, id) === undefined ? [] : [[id, defaultBase(type, id)]])), type).toEqual(bases);
  }
});
