import { expect, it } from "vitest";
import { defaultExecutionContext, entityTarget, selectEntities, type EntityHint, type ExecutionHost, type RuntimeEntity } from "./context.ts";

type Argument = {negated: boolean; key: string; value: {kind: "string"; value: string} | {kind: "range"; range: {min?: number; max?: number}} | {kind: "resource"; id: string; tag: boolean}};
const tag = (value: string, negated = false): Argument => ({negated, key: "tag", value: {kind: "string", value}});
const entity = (id: string, type: string, tags: string[]): RuntimeEntity => ({id, type, tags, position: [0, 0, 0], rotation: [0, 0],
  dimension: "minecraft:overworld", eyeHeight: 0});
const all = [entity("1", "minecraft:player", ["a", "b"]), entity("2", "minecraft:pig", ["a", "b"]), entity("3", "minecraft:player", ["a"]), entity("4", "minecraft:pig", [])];

/** The hint each selection gives the host, and its result with a host that honors the hint and one that ignores it. */
function select(variable: string, args: Argument[]) {
  const hints: (EntityHint | undefined)[] = [];
  const honoring: ExecutionHost = {entities: hint => {
    hints.push(hint);
    return all.filter(e => (!hint?.playersOnly || e.type === "minecraft:player") && (hint?.type === undefined || e.type === hint.type) && (hint?.tags ?? []).every(t => e.tags.includes(t)) && !hint?.without?.some(t => e.tags.includes(t)));
  }, readBlock: () => undefined};
  const target = entityTarget({kind: "selector", selector: {variable, arguments: args}})!;
  const result = selectEntities(honoring, defaultExecutionContext(), target);
  const ignoring = selectEntities({entities: () => all, readBlock: () => undefined}, defaultExecutionContext(), target);
  expect(result).toEqual(ignoring);
  return {hint: hints[0], ids: Array.isArray(result) ? result.map(e => e.id) : result};
}

it("narrows @e enumeration to the positive tags and to players for player selectors (#1281)", () => {
  expect(select("a", [])).toEqual({hint: {tags: [], playersOnly: true}, ids: ["1", "3"]});
  expect(select("e", [tag("a"), tag("b")])).toEqual({hint: {tags: ["a", "b"], playersOnly: false}, ids: ["1", "2"]});
  // An empty tag stands for no tags at all, or any.
  expect(select("a", [tag("a"), tag("b", true), tag("", true)])).toEqual({hint: {tags: ["a"], playersOnly: true, without: ["b"]}, ids: ["3"]});
  expect(select("e", [tag("b", true)])).toEqual({hint: {tags: [], playersOnly: false, without: ["b"]}, ids: ["3", "4"]});
  expect(select("e", [tag("", false)])).toEqual({hint: undefined, ids: ["4"]});
  expect(select("e", [{negated: false, key: "level", value: {kind: "range", range: {min: 0}}}]).hint).toEqual({tags: [], playersOnly: true});
});

it("narrows @e enumeration to a positive type, but not to a negated one or a tag (#1321)", () => {
  const type = (id: string, negated = false): Argument => ({negated, key: "type", value: {kind: "resource", id, tag: false}});
  expect(select("e", [type("minecraft:pig")])).toEqual({hint: {tags: [], playersOnly: false, type: "minecraft:pig"}, ids: ["2", "4"]});
  expect(select("e", [type("minecraft:pig"), tag("a")])).toEqual({hint: {tags: ["a"], playersOnly: false, type: "minecraft:pig"}, ids: ["2"]});
  expect(select("e", [type("minecraft:player")])).toEqual({hint: {tags: [], playersOnly: true}, ids: ["1", "3"]});
  expect(select("a", [type("minecraft:pig")])).toEqual({hint: {tags: [], playersOnly: true}, ids: []});
  expect(select("e", [type("minecraft:pig", true)])).toEqual({hint: undefined, ids: ["1", "3"]});
});
