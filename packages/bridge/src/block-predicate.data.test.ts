import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  blockStateKey, CommandParser, executeCommand, isAirId, MappingLookup, prepareBlockPredicates, RuntimeState, toCommandIR, vinePart,
  type BedrockBlockState, type Block, type CommandTreeNode, type ExecutionHost, type MappingTables,
} from "@je2be/core";
import { commandMappings } from "@je2be/converter";
import { paths } from "./paths.ts";

// #676: which `if|unless block` conditions the converter hands to the Bedrock block check, with the fixed Geyser tables.
const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const tables = JSON.parse(readFileSync(paths.mappings, "utf8")) as MappingTables;
const mappings = new MappingLookup(tables);

function prepared(line: string) {
  const parsed = parser.parse(line);
  if (!parsed.ok) throw new Error(`${line}: ${parsed.error.message}`);
  const ir = toCommandIR(line, parsed.nodes);
  prepareBlockPredicates(ir, mappings);
  return ir;
}
const predicateOf = (line: string) => {
  const value = prepared(line).context.find(step => step.nodes[0]?.name === "block")?.nodes[2]?.value;
  return value?.kind === "block" ? value.bedrockPredicate : undefined;
};

it("attaches a Bedrock block check only to conditions with exactly one Bedrock reading", () => {
  expect(predicateOf("execute if block ~ ~-1 ~ minecraft:stone run say x")).toEqual({id: "minecraft:stone", states: {}});
  expect(predicateOf("execute unless block 0 0 0 stone run say x")).toEqual({id: "minecraft:stone", states: {}});
  expect(predicateOf("execute if block 0 0 0 minecraft:oak_stairs[facing=east,half=top] run say x"))
    .toEqual({id: "minecraft:oak_stairs", states: {upside_down_bit: true, weirdo_direction: 0}});
  // Conditions in `return run` and the terminal condition are prepared too.
  const nested = prepared("return run execute if block 0 0 0 stone");
  expect(nested.command?.run?.context[0]?.nodes[2]?.value).toMatchObject({bedrockPredicate: {id: "minecraft:stone"}});
  // A plate that something steps on has the signal 1, while a placed `powered=true` has 15 (#1512).
  expect(predicateOf("execute if block 0 0 0 stone_pressure_plate[powered=true] run say x")).toEqual({id: "minecraft:stone_pressure_plate", states: {}, except: {redstone_signal: 0}});
  expect(predicateOf("execute if block 0 0 0 stone_pressure_plate[powered=false] run say x")).toEqual({id: "minecraft:stone_pressure_plate", states: {redstone_signal: 0}});
  // air, cave_air and void_air all become Bedrock air, so each of them checks it (#1223).
  for (const id of ["air", "cave_air", "void_air"]) {
    expect(predicateOf(`execute if block 0 0 0 minecraft:${id} run say x`), id).toEqual({id: "minecraft:air", states: {}});
  }
  for (const line of [
    // Waterlogging is not a Bedrock block state.
    "execute if block 0 0 0 minecraft:oak_stairs[waterlogged=true] run say x",
    "execute if block 0 0 0 #minecraft:stairs run say x",
    "execute if block 0 0 0 minecraft:chest{Items:[]} run say x",
  ]) expect(predicateOf(line), line).toBeUndefined();
});

/** The runtime's read path (`readBlockCandidates` in the product host), from a Bedrock state of the table. */
function readPath(id: string, observed: Record<string, string | number | boolean>, rows = mappings.blockReadMappings()) {
  return (rows[id] ?? []).filter(([states]) => Object.entries(states).every(([key, value]) => observed[key] === value))
    .map(([, javaId, states]): Block => ({kind: "block", id: javaId, states, tag: false}));
}

it("gives the same answer as reading the block back for every Bedrock state of the fixed tables", () => {
  const rows = mappings.blockReadMappings();
  const reads = new Map(Object.keys(rows).map(id => [id, rows[id]!.map(([observed]) => ({observed, candidates: readPath(id, observed, rows)}))]));
  const conditions = new Map<string, {id: string; states: Record<string, string>}>();
  for (const row of tables.blocks) {
    for (const states of [{}, ...Object.entries(row.java.states).map(([k, v]) => ({[k]: v}))]) {
      const condition = {id: row.java.id, states};
      conditions.set(JSON.stringify(condition), condition);
    }
  }
  const failures: string[] = [];
  let checked = 0, attached = 0;
  for (const [key, condition] of conditions) {
    const target = mappings.runtimeBlockPredicate(condition.id, condition.states);
    if (!target) continue;
    attached++;
    for (const {observed, candidates} of reads.get(target.id) ?? []) {
      if (!candidates.length) continue;
      const hits = candidates.filter(block => (block.id === condition.id || isAirId(condition.id) && isAirId(block.id)) && Object.entries(condition.states).every(([k, v]) => block.states[k] === v)).length;
      const holds = (states: typeof target.states) => Object.entries(states).every(([k, v]) => observed[k] === v);
      const matched = holds(target.states) && !(target.except && holds(target.except));
      // The read path must not be ambiguous, and must agree with Block.matches.
      if ((hits !== 0 && hits !== candidates.length) || (hits > 0) !== matched) failures.push(`${key} on ${JSON.stringify(observed)}`);
      checked++;
    }
  }
  expect(failures.slice(0, 10)).toEqual([]);
  expect(attached).toBeGreaterThan(1000);
  expect(checked).toBeGreaterThan(attached);
}, 60_000);

it("checks attached conditions with matchBlock and leaves the others on the read path", () => {
  const calls: string[] = [];
  const stone: Block = {kind: "block", id: "minecraft:stone", tag: false, states: {}};
  const host: ExecutionHost = {
    entities: () => [],
    readBlock: () => stone,
    readBlockCandidates: () => { calls.push("read"); return [stone]; },
    matchBlock: (_dimension, _position, predicate) => { calls.push("match"); return predicate.id === "minecraft:stone"; },
  };
  const state = new RuntimeState(host);
  expect(executeCommand(state, prepared("execute if block 0 0 0 stone"))).toEqual({success: true, result: 1});
  expect(executeCommand(state, prepared("execute unless block 0 0 0 stone"))).toMatchObject({success: false});
  expect(calls).toEqual(["match", "match"]);
  calls.length = 0;
  expect(executeCommand(state, prepared("execute if block 0 0 0 oak_stairs[waterlogged=true]"))).toMatchObject({success: false});
  expect(calls).toEqual(["read"]);
});

it("selects no other Java block that Bedrock tells apart, for every ID of the tables (#1568)", () => {
  const holds = (observed: Record<string, string | number | boolean>, states: Record<string, string | number | boolean>) =>
    Object.entries(states).every(([k, v]) => observed[k] === v);
  for (const lookup of [mappings, commandMappings(tables, true)]) {
    const rows = lookup.blockReadMappings(), failures: string[] = [], excluded = new Set<string>();
    const seen = new Set<string>();
    let checked = 0;
    for (const {java: {id, states: all}} of tables.blocks) for (const states of [{}, ...Object.entries(all).map(([k, v]) => ({[k]: v}))]) {
      const key = id + JSON.stringify(states);
      if (seen.has(key)) continue;
      seen.add(key);
      const single = lookup.blockPredicate(id, states), split = lookup.blockPredicateTargets(id, states);
      const ways: {targets: BedrockBlockState[]; except: BedrockBlockState["states"][]}[] = [];
      if (single.status === "mapped") ways.push({targets: [single.target], except: []});
      if (single.status === "inexact" && single.reason === "other-blocks") {
        excluded.add(id);
        ways.push({targets: [single.target], except: single.except});
        if (split.status !== "mapped") failures.push(`${key} has no split`);
      }
      if (split.status === "mapped") ways.push({targets: split.targets, except: []});
      for (const {targets, except} of ways) for (const bedrockId of new Set(targets.map(target => target.id))) {
        checked++;
        const wanted = (javaId: string, javaStates: Record<string, string>) => javaId === id && Object.entries(states).every(([k, v]) => javaStates[k] === v);
        const own = new Set(rows[bedrockId]!.filter(([, javaId, javaStates]) => wanted(javaId, javaStates)).map(([observed]) => blockStateKey({id: bedrockId, states: observed})));
        for (const [observed, javaId] of rows[bedrockId]!) {
          // A Bedrock condition cannot tell the stem of a vine from its tip (#1569).
          if (javaId !== id && vinePart(javaId)) continue;
          const selected = targets.some(target => target.id === bedrockId && holds(observed, target.states)) && !except.some(other => holds(observed, other));
          if (selected !== own.has(blockStateKey({id: bedrockId, states: observed}))) failures.push(`${key} on ${JSON.stringify(observed)}`);
        }
      }
    }
    expect(failures.slice(0, 10)).toEqual([]);
    expect(checked).toBeGreaterThan(1000);
    expect([...excluded]).toEqual(expect.arrayContaining(["minecraft:water_cauldron", "minecraft:wall_torch"]));
  }
}, 60_000);
