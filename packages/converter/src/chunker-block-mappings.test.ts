import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { MappingLookup, type MappingTables } from "@je2be/core";
import { commandMappings, fluidPredicateRows, terrainCommandMappings, writeChunkerBlockMappings } from "./chunker-block-mappings.ts";
import { GEYSER_SOURCE } from "./geyser-source.ts";

it("keeps the Geyser state when the terrain conversion does not match the audit", () => {
  const java = { id: "minecraft:beetroots", states: { age: "1" } };
  const bedrock = { id: "minecraft:beetroot", states: { growth: 3 } };
  const tables: MappingTables = { schemaVersion: 1, source: GEYSER_SOURCE, blocks: [{ java, bedrock }], items: [] };
  const otherJar = fileURLToPath(new URL("../package.json", import.meta.url));

  for (const mappings of [
    terrainCommandMappings(tables, otherJar, "BEDROCK_R26_70"),
    terrainCommandMappings(tables, "", "BEDROCK_R26_50"),
    terrainCommandMappings({ ...tables, source: { ...tables.source, revision: "other" } }, "", "BEDROCK_R26_70"),
  ]) {
    expect(mappings.block(java.id, java.states)).toMatchObject({ status: "mapped", target: bedrock });
  }
});

it("matches fluid conditions by the still ID while placement keeps the flowing ID", () => {
  const water = (level: number, id: string) => ({
    java: { id: "minecraft:water", states: { level: String(level) } },
    bedrock: { id, states: { liquid_depth: level } },
  });
  const blocks = [water(0, "minecraft:water"), ...[1, 2, 8].map(level => water(level, "minecraft:flowing_water"))];
  const tables: MappingTables = { schemaVersion: 1, source: GEYSER_SOURCE, blocks, items: [] };
  const rows = fluidPredicateRows(blocks);
  expect(rows.map(row => row.bedrock.id)).toEqual(["minecraft:water", "minecraft:water", "minecraft:water"]);
  const mappings = new MappingLookup(tables, { predicateBlocks: rows });

  expect(mappings.block("minecraft:water", { level: "2" })).toMatchObject({ target: { id: "minecraft:flowing_water", states: { liquid_depth: 2 } } });
  expect(mappings.blockPredicate("minecraft:water", { level: "2" })).toMatchObject({ status: "mapped", target: { id: "minecraft:water", states: { liquid_depth: 2 } } });
  expect(mappings.blockPredicate("minecraft:water")).toMatchObject({ status: "mapped", target: { id: "minecraft:water", states: {} } });
  expect(new MappingLookup(tables).blockPredicate("minecraft:water")).toEqual({ status: "inexact", reason: "multiple-ids" });
});

it("places and reads a lever as powered exactly when open_bit is set", () => {
  // The fixed Geyser table flips open_bit for floor levers facing south.
  const lever = (facing: string, powered: boolean) => ({
    java: { id: "minecraft:lever", states: { face: "floor", facing, powered: String(powered) } },
    bedrock: { id: "minecraft:lever", states: { lever_direction: "up_north_south", open_bit: facing === "south" ? !powered : powered } },
  });
  const blocks = [lever("north", false), lever("north", true), lever("south", false), lever("south", true)];
  const tables: MappingTables = { schemaVersion: 1, source: GEYSER_SOURCE, blocks, items: [] };
  expect(new MappingLookup(tables).blockPredicate("minecraft:lever", { powered: "true" })).toEqual({ status: "inexact", reason: "collapsed-states" });

  for (const mappings of [commandMappings(tables), terrainCommandMappings(tables, "", "BEDROCK_R26_50")]) {
    expect(mappings.blockPredicate("minecraft:lever", { powered: "true" })).toMatchObject({ status: "mapped", target: { id: "minecraft:lever", states: { open_bit: true } } });
    expect(mappings.blockReadMappings()["minecraft:lever"]!.filter(([states]) => states.open_bit === true).map(([, , java]) => java.powered)).toEqual(["true", "true"]);
    expect(mappings.block("minecraft:lever", { face: "floor", facing: "south", powered: "true" })).toMatchObject({ target: { states: { lever_direction: "up_north_south", open_bit: true } } });
  }
});

it("places the growth of a pitcher crop and the level of a cauldron that Bedrock uses for them (#1521)", () => {
  const row = (id: string, states: Record<string, string>, bedrock: string, be: Record<string, string | number | boolean>) =>
    ({ java: { id: `minecraft:${id}`, states }, bedrock: { id: `minecraft:${bedrock}`, states: be } });
  const blocks = [
    ...[0, 1, 3, 5, 7].map((growth, age) => row("pitcher_crop", { age: String(age), half: "lower" }, "pitcher_crop", { growth, upper_block_bit: false })),
    row("cauldron", {}, "cauldron", { cauldron_liquid: "water", fill_level: 0 }),
    ...[3, 4, 6].map((fill_level, i) => row("water_cauldron", { level: String(i + 1) }, "cauldron", { cauldron_liquid: "water", fill_level })),
  ];
  const mappings = commandMappings({ schemaVersion: 1, source: GEYSER_SOURCE, blocks, items: [] });
  for (let age = 0; age < 5; age++) expect(mappings.block("minecraft:pitcher_crop", { age: String(age), half: "lower" })).toMatchObject({ target: { states: { growth: age, upper_block_bit: false } } });
  for (const level of [1, 2, 3]) expect(mappings.block("minecraft:water_cauldron", { level: String(level) })).toMatchObject({ target: { states: { fill_level: level * 2 } } });
  expect(mappings.block("minecraft:cauldron")).toMatchObject({ target: { states: { fill_level: 0 } } });
});

it("corrects the terrain of the blocks that the input's own Chunker mappings do not name", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-chunker-mappings-")), output = join(dir, "out.json");
  const rules = () => (JSON.parse(readFileSync(output, "utf8")) as { identifiers: { old_identifier: string; old_state_values?: Record<string, string>; new_state_values?: Record<string, unknown> }[] }).identifiers;
  try {
    writeChunkerBlockMappings(dir, output);
    expect([...new Set(rules().map(rule => rule.old_identifier))]).toEqual(["minecraft:lever", "minecraft:bamboo", "minecraft:sweet_berry_bush",
      "minecraft:kelp_plant", "minecraft:twisting_vines_plant", "minecraft:weeping_vines_plant", "minecraft:cave_vines_plant", "minecraft:mushroom_stem"]);
    const stems = rules().filter(rule => rule.old_identifier === "minecraft:mushroom_stem");
    expect(stems.map(rule => rule.new_state_values?.huge_mushroom_bits)).toEqual([0, ...Array<number>(15).fill(10)]);
    // Chunker swaps the thickness (`age`) and `stage`.
    expect(rules().find(rule => rule.old_identifier === "minecraft:bamboo" && rule.old_state_values?.age === "1" && rule.old_state_values.stage === "0")?.new_state_values).toMatchObject({ bamboo_stalk_thickness: "thick" });
    const own = { old_identifier: "minecraft:bamboo", new_identifier: "minecraft:stone" };
    writeFileSync(join(dir, "block_mappings.chunker.json"), JSON.stringify({ identifiers: [own] }));
    writeChunkerBlockMappings(dir, output);
    expect(rules().filter(rule => rule.old_identifier === "minecraft:bamboo")).toEqual([own]);
    expect(rules().some(rule => rule.old_identifier === "minecraft:sweet_berry_bush")).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("writes the states that Bedrock gives the meaning of the Java ones (#1569)", () => {
  const row = (id: string, states: Record<string, string>, bedrock: string, be: Record<string, string | number | boolean>) =>
    ({ java: { id: `minecraft:${id}`, states }, bedrock: { id: `minecraft:${bedrock}`, states: be } });
  const mappings = commandMappings({ schemaVersion: 1, source: GEYSER_SOURCE, items: [], blocks: [
    row("hopper", { enabled: "true", facing: "down" }, "hopper", { facing_direction: 0, toggle_bit: true }),
    row("small_dripleaf", { facing: "north", half: "lower" }, "small_dripleaf_block", { "minecraft:cardinal_direction": "west", upper_block_bit: false }),
    row("crafter", { orientation: "up_east" }, "crafter", { orientation: "up_east" }),
    row("crafter", { orientation: "down_east" }, "crafter", { orientation: "down_east" }),
    row("oak_hanging_sign", { attached: "false", rotation: "5" }, "oak_hanging_sign", { attached_bit: false, facing_direction: 2, ground_sign_direction: 5, hanging: true }),
    row("oak_wall_hanging_sign", { facing: "north" }, "oak_hanging_sign", { attached_bit: true, facing_direction: 2, ground_sign_direction: 8, hanging: false }),
  ] });
  const states = (id: string, java: Record<string, string>) => mappings.block(`minecraft:${id}`, java);
  expect(states("hopper", { enabled: "true", facing: "down" })).toMatchObject({ target: { states: { toggle_bit: false } } });
  expect(states("small_dripleaf", { facing: "north", half: "lower" })).toMatchObject({ target: { states: { "minecraft:cardinal_direction": "north" } } });
  expect(states("crafter", { orientation: "up_east" })).toMatchObject({ target: { states: { orientation: "up_west" } } });
  expect(states("crafter", { orientation: "down_east" })).toMatchObject({ target: { states: { orientation: "down_east" } } });
  expect(states("oak_hanging_sign", { attached: "false", rotation: "5" })).toMatchObject({ target: { states: { facing_direction: 4, ground_sign_direction: 5 } } });
  expect(states("oak_wall_hanging_sign", { facing: "north" })).toMatchObject({ target: { states: { attached_bit: false, facing_direction: 2, ground_sign_direction: 0 } } });
});
