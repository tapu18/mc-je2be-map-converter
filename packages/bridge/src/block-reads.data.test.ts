import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  blockReadLookup, CommandParser, executeCommand, initPackDataModule, MappingLookup, OTHER_JAVA_BLOCK, prepareBlockPredicates, readPredicate,
  RuntimeState, serializeCommandIR, toCommandIR, type Block, type BlockReadTable, type CommandTreeNode, type ExecutionHost, type MappingTables,
} from "@je2be/core";
import { blockReadNeeds, blockReadTable, namedBlockTags } from "@je2be/converter";
import { paths } from "./paths.ts";

// #1069: scripts/data.js carries only the reverse block rows that the runtime's conditions can read, in a compact form.
const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const mappings = new MappingLookup(JSON.parse(readFileSync(paths.mappings, "utf8")) as MappingTables);
const full = mappings.blockReadMappings();

function prepared(line: string) {
  const parsed = parser.parse(line);
  if (!parsed.ok) throw new Error(`${line}: ${parsed.error.message}`);
  const ir = toCommandIR(line, parsed.nodes);
  prepareBlockPredicates(ir, mappings);
  return ir;
}
/** Runtime data as the converter writes it: functions hold serialized IR. */
const packOf = (...lines: string[]) => ({packs: [{functions: {"demo:f": lines.map(line => serializeCommandIR({grammarVersion: "1.21.11", textFormat: "snbt", ir: prepared(line)}))}}]});
const dataSize = (table: BlockReadTable) => initPackDataModule({objectives: [], entities: [], blockStates: table}).length;

it("writes the full table at less than half its object form", () => {
  const compact = blockReadTable(full, "all")!;
  expect(compact.partial).toBeUndefined();
  const lookup = blockReadLookup(JSON.parse(JSON.stringify(compact)));
  for (const id of Object.keys(full)) expect(lookup.rows(id)).toEqual(full[id]);
  expect(dataSize(compact)).toBeLessThan(dataSize(full) / 2);
  expect(dataSize(full)).toBeGreaterThan(7_000_000);
}, 60_000);

it("finds the Java blocks that conditions read back", () => {
  expect(blockReadNeeds([packOf("execute if block 0 0 0 stone run say x", "execute if block 0 0 0 cave_air run say x", "setblock 0 0 0 dirt", "fill 0 0 0 1 1 1 air replace #logs")])).toEqual(new Set());
  expect(blockReadNeeds([packOf("execute if block 0 0 0 oak_slab[waterlogged=true] run say x", "execute unless block 0 0 0 chest{Items:[]} run say x")]))
    .toEqual(new Set(["minecraft:oak_slab", "minecraft:chest"]));
  expect(blockReadNeeds([{chain: [prepared("return run execute if block 0 0 0 oak_stairs[waterlogged=true]")]}])).toEqual(new Set(["minecraft:oak_stairs"]));
  expect(blockReadNeeds([packOf("execute if blocks 0 0 0 1 1 1 5 5 5 all run say x")])).toBe("all");
  // A block tag reads its own blocks only (#1275). An unknown tag fails unread, and an empty one still reads the position.
  const tagged = [packOf("execute if block 0 0 0 #demo:few run say x", "return run execute unless block 0 0 0 #demo:empty", "execute if block 0 0 0 #demo:unknown run say x", "fill 0 0 0 1 1 1 air replace #logs")];
  expect(namedBlockTags(tagged)).toEqual(new Set(["demo:few", "demo:empty", "demo:unknown"]));
  expect(blockReadNeeds(tagged, tag => ({"demo:few": ["minecraft:stone", "minecraft:oak_log"], "demo:empty": []})[tag])).toEqual(new Set(["minecraft:stone", "minecraft:oak_log", "minecraft:air"]));
  // With the tables, location predicates use matchBlock. Without them, they read the block back.
  const location = {condition: "minecraft:location_check", predicate: {block: {blocks: ["minecraft:air", "minecraft:stone"]}}};
  expect(blockReadNeeds([{predicates: {"demo:p": readPredicate(location, mappings)}}])).toEqual(new Set());
  expect(blockReadNeeds([{predicates: {"demo:p": readPredicate(location)}}])).toEqual(new Set(["minecraft:air", "minecraft:stone"]));
  expect(blockReadNeeds([{predicates: {"demo:p": readPredicate({condition: "minecraft:location_check", predicate: {block: {}}})}}])).toBe("all");
});

it("answers the conditions as the full table does, from the rows of their Java blocks only", () => {
  const lines = ["execute if block 0 0 0 oak_slab[waterlogged=true]", "execute if block 0 0 0 oak_stairs[waterlogged=true]",
    "execute unless block 0 0 0 oak_stairs[waterlogged=false]", "execute if block 0 0 0 lectern[has_book=true]"].map(prepared);
  const needs = blockReadNeeds([lines]);
  expect(needs).not.toBe("all");
  const partial = blockReadTable(full, needs)!;
  expect(partial.partial).toBe(true);
  expect(dataSize(partial)).toBeLessThan(20_000);
  // The read path of the product host (`readBlockCandidates`), without the waterlogged and lectern book reads.
  const readWith = (table: BlockReadTable) => {
    const lookup = blockReadLookup(table);
    return (id: string, observed: Record<string, string | number | boolean>): Block[] => {
      const rows = lookup.rows(id);
      if (!rows) return lookup.partial ? [{kind: "block", id: OTHER_JAVA_BLOCK, states: {}, tag: false}] : [];
      return rows.filter(([states]) => Object.entries(states).every(([k, v]) => observed[k] === v)).map(([, javaId, states]) => ({kind: "block", id: javaId, states, tag: false}));
    };
  };
  const reads = [readWith(full), readWith(JSON.parse(JSON.stringify(partial)))];
  let compared = 0;
  for (const [id, rows] of Object.entries(full)) {
    for (const [observed] of rows) {
      const [expected, actual] = reads.map(read => lines.map(ir => {
        const candidates = read(id, observed);
        const host: ExecutionHost = {entities: () => [], readBlock: () => undefined, readBlockCandidates: () => candidates};
        return executeCommand(new RuntimeState(host), ir);
      }));
      expect(actual, `${id} ${JSON.stringify(observed)}`).toEqual(expected);
      compared++;
    }
  }
  expect(compared).toBeGreaterThan(30_000);
}, 120_000);
