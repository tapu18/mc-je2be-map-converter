import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { defaultExecutionContext, MappingLookup, predicateProblems, readAdvancementDefinition, readLootTable, readPredicate, RuntimeState, type ExecutionHost, type MappingTables } from "@je2be/core";
import { advancements, booleans, lootTables, predicates, values } from "./loose-json/cases.ts";
import { paths } from "./paths.ts";

// Compare the readers with versioned-grammar-loose-json.servers.test.ts's record of Java (#1682).
type Progress = { start: boolean; a: boolean; both: boolean; revoked: boolean };
type Outcomes = { predicates: Record<string, boolean | "not loaded">; lootTables: Record<string, unknown>; advancements: Record<string, Progress | "not loaded"> };
const java = JSON.parse(readFileSync(new URL("./loose-json/java.json", import.meta.url), "utf8")) as Record<string, Outcomes>;
const mappings = new MappingLookup(JSON.parse(readFileSync(paths.mappings, "utf8")) as MappingTables);

/** The blocks around the test entity, in Bedrock's form. */
const world = new Map([
  ["8,-61,8", mappings.blockPredicateTargets("minecraft:farmland", { moisture: "7" })],
  ["9,-60,8", mappings.blockPredicateTargets("minecraft:oak_fence_gate", { facing: "north", in_wall: "false", open: "false" })],
].map(([at, mapped]) => {
  if (typeof mapped === "string" || mapped!.status !== "mapped") throw new Error(`no block at ${String(at)}`);
  return [at as string, mapped!.targets[0]!];
}));
const zombie = { id: "z", type: "minecraft:zombie", tags: ["probe"], position: [8.5, -60, 8.5] as [number, number, number], rotation: [0, 0] as [number, number], dimension: "minecraft:overworld", eyeHeight: 1.7 };
const host = {
  entities: () => [zombie], readBlock: () => undefined, isBlockLoaded: () => true, entityPredicateFlag: () => false,
  worldTime: () => ({ day: 0, timeOfDay: 0 }), relatedEntities: () => [],
  matchBlock: (_dimension: string, at: number[], block: { id: string; states: Record<string, unknown> }) => {
    const actual = world.get(at.join());
    return actual?.id === block.id && Object.entries(block.states).every(([key, value]) => actual.states[key] === value);
  },
} as unknown as ExecutionHost;

/** The outcome at the runtime, or `reported` when the converter names the part it cannot read. */
function evaluate(id: string, version: string): boolean | string {
  const predicate = readPredicate(predicates[id], mappings, version);
  if (predicateProblems(predicate).length) return "reported";
  const state = new RuntimeState();
  state.host = host;
  state.scores.addObjective("probe");
  state.scores.set("z", "probe", 3);
  state.predicates.definitions.set("probe:p", JSON.parse(JSON.stringify(predicate)));
  return state.predicates.evaluate("probe:p", { ...defaultExecutionContext(), executor: "z", position: zombie.position }, host);
}

/** Forms that Java loads and the converter reports. */
const reported: Record<string, string[]> = {
  "1.20": ["type_null"], "1.20.1": ["type_null"],
  "1.20.2": ["range_string", "range_string_other", "range_empty", "flag_one", "flag_zero", "type_null"],
  "1.20.3": ["range_string", "range_string_other", "range_empty", "flag_one", "flag_zero", "type_null"],
};

describe.each(Object.keys(reported))("JSON values of another type on Java %s (#1682)", version => {
  const recorded = java[version]!;

  it("evaluates predicates as Java does, or reports them", () => {
    const expected = Object.fromEntries(Object.entries(recorded.predicates).map(([id, value]) => [id, value === "not loaded" || reported[version]!.includes(id) ? "reported" : value]));
    expect(Object.fromEntries(Object.keys(predicates).map(id => [id, evaluate(id, version)]))).toEqual(expected);
  });

  it("reads the boolean fields of loot functions as Java does", () => {
    const read = (id: string) => readLootTable(lootTables[id], undefined, version);
    for (const name of Object.keys(booleans)) for (const key of Object.keys(values)) {
      const same = ["true", "false"].find(value => JSON.stringify(recorded.lootTables[`${name}_${value}`]) === JSON.stringify(recorded.lootTables[`${name}_${key}`]));
      // From 1.20.2 a number other than 0 is true, which the converter does not read.
      if (key === "one" && !version.match(/^1\.20(\.1)?$/)) { expect(same).toBe("true"); continue; }
      expect(read(`${name}_${key}`), `${name}_${key}`).toEqual(read(`${name}_${same}`));
      expect(read(`${name}_${key}`).problems).toEqual([]);
    }
  });

  it("completes advancements when Java does", () => {
    const observed = Object.fromEntries(Object.entries(advancements).map(([id, raw]) => {
      const definition = readAdvancementDefinition(raw, mappings, version);
      if (!definition) return [id, "not loaded"];
      const { advancements: state } = new RuntimeState();
      state.setDefinitions(new Map([["probe:a", definition]]));
      const done = () => state.matches("p", { "probe:a": true }), after = (grant: boolean, name: string) => { state.change("p", "probe:a", grant, name); return done(); };
      return [id, { start: done(), a: after(true, "a"), both: after(true, "b"), revoked: after(false, "a") }];
    }));
    expect(observed).toEqual(recorded.advancements);
  });
});

it("reports a range that narrows the age of a vine, whose tip is told from its stem only when the block is read (#1569)", () => {
  const read = (age: unknown) => readPredicate({ condition: "minecraft:location_check", predicate: { block: { blocks: ["minecraft:kelp"], state: { age } } } }, mappings, "1.20.1");
  expect(predicateProblems(read({ min: 3 }))).toHaveLength(1);
  expect(predicateProblems(read({ min: 0, max: 25 }))).toEqual([]);
  expect(predicateProblems(read(3))).toEqual([]);
});
