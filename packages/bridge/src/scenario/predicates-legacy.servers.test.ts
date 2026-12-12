import { expect, it } from "vitest";
import { javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { readPredicate } from "@je2be/core";
import { predicatesLegacyItems } from "./predicates-legacy-items.ts";
import { loadScenarios, readGolden } from "./load.ts";
import { runJava } from "./run.ts";

/** The same predicate tree in the pre-26.3 codec: explicit reference and condition fields. */
function legacy(value: unknown): unknown {
  if (typeof value === "string") return {condition: "minecraft:reference", name: value};
  if (Array.isArray(value)) return value.map(legacy);
  if (!value || typeof value !== "object") throw Error("unexpected predicate");
  const o = value as Record<string, unknown>;
  const {type, ...fields} = o;
  if (type === "minecraft:all_of" || type === "minecraft:any_of") fields.terms = legacy(Array.isArray(fields.terms) ? fields.terms : [fields.terms]);
  if (type === "minecraft:inverted") fields.term = legacy(fields.term);
  if (type === "minecraft:entity_properties") {
    fields.predicate = Object.fromEntries(Object.entries(fields.predicate as Record<string, unknown>)
      .map(([k, v]) => [k === "minecraft:entity_type" ? "type" : k.replace(/^minecraft:/, ""), v]));
  }
  return {condition: type, ...fields};
}

it("matches legacy predicate conditions, references and arrays on Java 1.21.4 against current golden data", async () => {
  const scenario = loadScenarios().find(s => s.id === "datapack/predicates")!;
  const definitions = Object.fromEntries(Object.entries(scenario.datapack!.predicates!).map(([id, p]) => [id, legacy(p)]));
  // Legacy JSON list shorthand is an implicit all_of.
  definitions["probe:array"] = (definitions["probe:array"] as {terms: unknown}).terms;
  for (const [id, p] of Object.entries(definitions)) {
    expect(readPredicate(p), id).toEqual(readPredicate(scenario.datapack!.predicates![id]));
  }
  const source = javaGrammarSources().find(s => s.version === "1.21.4")!;
  const g = await setupJavaGrammar(source);
  const java = await runJava({...scenario, datapack: {...scenario.datapack!, predicates: definitions}}, {
    runtime: {java: g.java, serverDirectory: g.serverDirectory}, packFormat: g.packFormat,
    packMinor: g.packMinor, functionDirectory: g.source.functionDirectory,
  });
  expect(java.state).toEqual(readGolden(scenario)!.state);
});

it("matches Java 1.20.4's equipment item nbt against the compiled predicates (#582)", async () => {
  const source = javaGrammarSources().find(s => s.version === "1.20.4")!;
  const g = await setupJavaGrammar(source);
  const {scenario, expected} = predicatesLegacyItems();
  const java = await runJava(scenario, {
    runtime: {java: g.java, serverDirectory: g.serverDirectory}, packFormat: g.packFormat,
    packMinor: g.packMinor, functionDirectory: g.source.functionDirectory,
  });
  expect(java.state.scores!.r).toEqual(expected);
});
