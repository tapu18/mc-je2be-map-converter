import { describe, expect, it } from "vitest";
import { blockStateKey, MappingLookup, type MappingTables } from "./mappings.ts";

function tables(): MappingTables {
  return {
    schemaVersion: 1,
    source: { repository: "test", revision: "test", javaVersion: "test", bedrockVersion: "test", sha256: {} },
    blocks: [
      ...["false", "true"].map((waterlogged) => ({
        java: { id: "minecraft:oak_stairs", states: { facing: "east", half: "top", waterlogged } },
        bedrock: { id: "minecraft:oak_stairs", states: { weirdo_direction: 0, upside_down_bit: true } },
      })),
      { java: { id: "minecraft:stone", states: {} }, bedrock: { id: "minecraft:stone", states: {} } },
    ],
    items: [
      { javaId: "minecraft:arrow", bedrockId: "minecraft:arrow" },
      { javaId: "minecraft:test_arrow", bedrockId: "minecraft:arrow", data: 0 },
      { javaId: "minecraft:tipped_arrow", bedrockId: "minecraft:arrow", data: 5 },
    ],
  };
}

describe("mapping lookup", () => {
  it("matches complete states regardless of order and identifies collapsed/waterlogged states", () => {
    const lookup = new MappingLookup(tables());
    expect(lookup.block("minecraft:oak_stairs", { waterlogged: "true", half: "top", facing: "east" })).toEqual({
      status: "mapped", target: { id: "minecraft:oak_stairs", states: { weirdo_direction: 0, upside_down_bit: true } },
      sharedBy: 2, waterlogged: true, verification: "unverified",
    });
    expect(lookup.block("minecraft:stone")).toMatchObject({ status: "mapped", sharedBy: 1, waterlogged: false });
  });

  it("does not silently default partial conditions or pass through unsupported states", () => {
    const lookup = new MappingLookup(tables());
    expect(lookup.block("minecraft:oak_stairs", { facing: "east" })).toEqual({ status: "incomplete-state" });
    expect(lookup.block("minecraft:oak_stairs", { facing: "west", half: "top", waterlogged: "false" })).toEqual({ status: "unknown-state" });
    expect(lookup.block("minecraft:stone", { invalid: "x" })).toEqual({ status: "unknown-state" });
    expect(lookup.block("custom:stone")).toEqual({ status: "unknown-block" });
    expect(blockStateKey({ id: "minecraft:stone", states: { bit: true } })).not.toBe(blockStateKey({ id: "minecraft:stone", states: { bit: "true" } }));
  });

  it("maps partial block predicates only when the BE predicate selects exactly the same rows", () => {
    const t = tables();
    t.blocks.push(
      ...["false", "true"].map((waterlogged) => ({
        java: { id: "minecraft:oak_stairs", states: { facing: "west", half: "top", waterlogged } },
        bedrock: { id: "minecraft:oak_stairs", states: { weirdo_direction: 1, upside_down_bit: true } },
      })),
      { java: { id: "minecraft:smooth_stone", states: {} }, bedrock: { id: "minecraft:stone", states: { stone_type: "smooth" } } },
    );
    t.blocks[2] = { java: { id: "minecraft:stone", states: {} }, bedrock: { id: "minecraft:stone", states: { stone_type: "stone" } } };
    const lookup = new MappingLookup(t);
    expect(lookup.blockPredicate("minecraft:oak_stairs")).toEqual({ status: "mapped", target: { id: "minecraft:oak_stairs", states: { upside_down_bit: true } }, verification: "unverified" });
    expect(lookup.blockPredicate("minecraft:oak_stairs", { facing: "west" })).toMatchObject({ target: { states: { weirdo_direction: 1, upside_down_bit: true } } });
    // waterlogged は BE の状態にないため、片方だけの条件は書けない
    expect(lookup.blockPredicate("minecraft:oak_stairs", { waterlogged: "true" })).toEqual({ status: "inexact", reason: "waterlogged" });
    expect(lookup.blockPredicate("minecraft:stone")).toMatchObject({ status: "mapped", target: { states: { stone_type: "stone" } } });
    // 別の Java のブロックが同じ BE の状態になっても、変換後は見分けられないため問わない
    t.blocks.push({ java: { id: "minecraft:cave_air", states: {} }, bedrock: { id: "minecraft:air", states: {} } }, { java: { id: "minecraft:air", states: {} }, bedrock: { id: "minecraft:air", states: {} } });
    expect(new MappingLookup(t).blockPredicate("minecraft:air")).toMatchObject({ status: "mapped", target: { id: "minecraft:air" } });
    expect(lookup.blockPredicate("minecraft:oak_stairs", { facing: "south" })).toEqual({ status: "unknown-state" });
    expect(lookup.blockPredicate("minecraft:oak_stairs", { color: "red" })).toEqual({ status: "unknown-state" });
    expect(lookup.blockPredicate("custom:x")).toEqual({ status: "unknown-block" });
  });

  it("gives the runtime a Bedrock block check only when reading the block back could not disagree (#676)", () => {
    const t = tables();
    t.blocks.push(
      ...["false", "true"].map((waterlogged) => ({
        java: { id: "minecraft:oak_stairs", states: { facing: "west", half: "top", waterlogged } },
        bedrock: { id: "minecraft:oak_stairs", states: { weirdo_direction: 1, upside_down_bit: true } },
      })),
      { java: { id: "minecraft:air", states: {} }, bedrock: { id: "minecraft:air", states: {} } },
      { java: { id: "minecraft:cave_air", states: {} }, bedrock: { id: "minecraft:air", states: {} } },
      { java: { id: "minecraft:dirt", states: { kind: "a" } }, bedrock: { id: "minecraft:dirt", states: { dirt_type: "normal" } } },
      { java: { id: "minecraft:dirt", states: { kind: "b" } }, bedrock: { id: "minecraft:dirt", states: {} } },
      { java: { id: "minecraft:glass", states: {} }, bedrock: { id: "minecraft:glass", states: { tint: 0 } } },
      { java: { id: "minecraft:tinted_glass", states: {} }, bedrock: { id: "minecraft:glass", states: { tint: 1 } } },
    );
    const lookup = new MappingLookup(t);
    expect(lookup.runtimeBlockPredicate("minecraft:stone")).toEqual({ id: "minecraft:stone", states: {} });
    expect(lookup.runtimeBlockPredicate("minecraft:oak_stairs", { facing: "west" })).toEqual({ id: "minecraft:oak_stairs", states: { weirdo_direction: 1, upside_down_bit: true } });
    // Another Java block shares the state: reading it back gives several candidates.
    expect(lookup.blockPredicate("minecraft:air")).toMatchObject({ status: "mapped" });
    expect(lookup.runtimeBlockPredicate("minecraft:air")).toBeUndefined();
    expect(lookup.runtimeBlockPredicate("minecraft:cave_air")).toBeUndefined();
    // A row that omits the tested Bedrock state is also a candidate for the matched block.
    expect(lookup.runtimeBlockPredicate("minecraft:dirt", { kind: "a" })).toBeUndefined();
    // Rows of other Java blocks that differ in a tested state cannot be candidates.
    expect(lookup.runtimeBlockPredicate("minecraft:glass")).toEqual({ id: "minecraft:glass", states: { tint: 0 } });
    expect(lookup.runtimeBlockPredicate("minecraft:oak_stairs", { waterlogged: "true" })).toBeUndefined();
    expect(lookup.runtimeBlockPredicate("custom:x")).toBeUndefined();
  });

  it("keeps item data and distinguishes variants while reporting shared targets", () => {
    const lookup = new MappingLookup(tables());
    expect(lookup.item("minecraft:arrow")).toMatchObject({ sharedBy: 2, verification: "unverified" });
    expect(lookup.item("minecraft:tipped_arrow")).toMatchObject({ target: { bedrockId: "minecraft:arrow", data: 5 }, sharedBy: 1 });
    expect(lookup.scriptItem("minecraft:arrow")).toBe("minecraft:arrow");
    expect(lookup.scriptItem("minecraft:test_arrow")).toBeUndefined();
    expect(lookup.scriptItem("minecraft:tipped_arrow")).toBeUndefined();
    expect(lookup.commandItem("minecraft:arrow")).toMatchObject({ bedrockId: "minecraft:arrow", data: 0 });
    expect(lookup.commandItem("minecraft:test_arrow")).toBeUndefined();
    expect(lookup.commandItem("minecraft:tipped_arrow")).toMatchObject({ bedrockId: "minecraft:arrow", data: 5 });
    expect(lookup.item("custom:arrow")).toEqual({ status: "unknown-item" });
  });

  it("rejects duplicate source rows rather than choosing one silently", () => {
    const blocks = tables();
    blocks.blocks.push(blocks.blocks[0]!);
    expect(() => new MappingLookup(blocks)).toThrow(/duplicate Java block state/);
    const items = tables();
    items.items.push(items.items[0]!);
    expect(() => new MappingLookup(items)).toThrow(/duplicate Java item/);
  });
});
