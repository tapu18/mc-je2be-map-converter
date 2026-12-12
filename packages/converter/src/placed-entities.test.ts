import { deserializeStorage, nbt, type NbtCompound, type NbtTag } from "@je2be/core";
import { describe, expect, it } from "vitest";
import type { JavaWorld } from "./java-world.ts";
import { collectPlacedEntities } from "./placed-entities.ts";

const world = (entities: NbtCompound[]) => ({
  dimensions: () => ["minecraft:overworld"],
  *entities() { yield* entities; },
}) as unknown as JavaWorld;
const base = (id: string, extra: Record<string, NbtTag>) => nbt.compound({
  id: nbt.string(id), Pos: nbt.list("double", [1.5, -50, 2.5].map(nbt.double)), Rotation: nbt.list("float", [90, 10].map(nbt.float)),
  Motion: nbt.list("double", [0, 0, 0].map(nbt.double)), Air: nbt.short(300), OnGround: nbt.byte(1), Fire: nbt.short(0), ...extra,
});

describe("collectPlacedEntities: 表示エンティティ (#640)", () => {
  it("保存された 3 種を仮想 NBT 付きの代替エンティティとして再配置する", () => {
    const { entities, report } = collectPlacedEntities(world([
      base("minecraft:text_display", { UUID: { type: "intArray", value: Int32Array.from([1, 2, 3, 4]) } as NbtTag, Tags: nbt.list("string", [nbt.string("t")]), text: nbt.compound({ text: nbt.string("Hi") }), billboard: nbt.string("center") }),
      base("minecraft:item_display", { item: nbt.compound({ id: nbt.string("minecraft:diamond"), count: nbt.int(2) }), Silent: nbt.byte(1) }),
      // 1.20〜26.2 の保存形式
      base("minecraft:block_display", { block_state: nbt.compound({ Name: nbt.string("minecraft:oak_log"), Properties: nbt.compound({ axis: nbt.string("x") }) }) }),
    ]), false, 4903, []);
    expect(report.skipped).toEqual([]);
    expect(entities.map((e) => [e.type, e.pos, e.rot, e.tags, e.persistent])).toEqual([
      ["je2be:text_display", { x: 1.5, y: -50, z: 2.5 }, { x: 10, y: 90 }, ["t"], true],
      ["je2be:item_display", { x: 1.5, y: -50, z: 2.5 }, { x: 10, y: 90 }, [], true],
      ["je2be:block_display", { x: 1.5, y: -50, z: 2.5 }, { x: 10, y: 90 }, [], true],
    ]);
    expect(entities[0]!.uuid).toBe("00000001-0000-0002-0000-000300000004");
    const [text, item, block] = entities.map((e) => deserializeStorage(e.displayNbt!).value);
    expect(text!.get("billboard")).toEqual(nbt.string("center"));
    expect(text!.get("text")).toEqual(nbt.string("Hi"));
    expect(item!.get("item")).toEqual(nbt.compound({ id: nbt.string("minecraft:diamond"), count: nbt.int(2) }));
    expect(block!.get("block_state")).toEqual(nbt.compound({ id: nbt.string("minecraft:oak_log"), properties: nbt.compound({ axis: nbt.string("x") }) }));
    // 既定値の共通の値（Motion・Air 等）は出さない。
    expect(report.fields.map((f) => [f.type, f.field])).toEqual([
      ["minecraft:text_display", "display"], ["minecraft:item_display", "display"], ["minecraft:item_display", "Rotation"], ["minecraft:item_display", "Silent"],
      ["minecraft:block_display", "display"], ["minecraft:block_display", "display"], ["minecraft:block_display", "Rotation"],
    ]);
  });

  it("1.21.5 より前の JSON テキストを読み、読めない表示は理由付きでスキップする", () => {
    const { entities, report } = collectPlacedEntities(world([
      base("minecraft:text_display", { text: nbt.string('{"text":"Old"}') }),
      base("minecraft:text_display", { text: nbt.string('{"score":{"name":"@p","objective":"o"}}') }),
    ]), false, 3839, []);
    expect(entities).toHaveLength(1);
    expect(deserializeStorage(entities[0]!.displayNbt!).value.get("text")).toEqual(nbt.string("Old"));
    expect(report.skipped.map((s) => s.reason)).toEqual([expect.stringMatching(/^表示エンティティの NBT を読み取れない: /)]);
  });
});

describe("collectPlacedEntities: 種類の変換 (#636)", () => {
  it("コマンドと同じ対応表で BE の ID にし、召喚できない・対応のない種類は理由付きでスキップする", () => {
    const ids = ["evoker", "zombified_piglin", "tropical_fish", "wind_charge", "end_crystal", "villager", "zombie_villager", "pig", "marker", "interaction",
      "falling_block", "illusioner", "mannequin"];
    const { entities, report } = collectPlacedEntities(world(ids.map((id, i) =>
      base(`minecraft:${id}`, { UUID: { type: "intArray", value: Int32Array.from([0, 0, 0, i + 1]) } as NbtTag }))), false, 4903, []);
    expect(entities.map((e) => e.type)).toEqual([
      "minecraft:evocation_illager", "minecraft:zombie_pigman", "minecraft:tropicalfish", "minecraft:wind_charge_projectile", "minecraft:ender_crystal",
      "minecraft:villager_v2", "minecraft:zombie_villager_v2", "minecraft:pig", "je2be:marker", "je2be:interaction",
    ]);
    expect(report.scheduled).toBe(10);
    expect(report.skipped.map((s) => [s.type, s.reason])).toEqual([
      ["minecraft:falling_block", "BE で召喚できない種類 minecraft:falling_block"],
      ["minecraft:illusioner", "BE に対応する種類がない minecraft:illusioner"],
      ["minecraft:mannequin", "BE に対応する種類がない minecraft:mannequin"],
    ]);
  });
});

it("装備に正規 ID と平坦化済み ID を使い、衝突する派生種と色付きベッドを報告する (#701)", () => {
  const rows = [
    ["stick", "stick", 0], ["debug_stick", "stick", 0],
    ["arrow", "arrow", 0], ["spectral_arrow", "arrow", 0], ["tipped_arrow", "arrow", 0],
    ["book", "book", 0], ["knowledge_book", "book", 0],
    ["birch_planks", "birch_planks", 2], ["red_concrete", "red_concrete", 14],
    ["white_bed", "bed", 0], ["red_bed", "bed", 14],
  ] as const;
  const id = (value: string) => "minecraft:" + value;
  const {entities, report} = collectPlacedEntities(world(rows.map(([java]) => base("minecraft:armor_stand", {
    equipment: nbt.compound({mainhand: nbt.compound({id: nbt.string(id(java)), count: nbt.int(1)})}),
  }))), false, 5023, rows.map(([java, bedrock, data]) => ({javaId: id(java), bedrockId: id(bedrock), data})));
  expect(entities.flatMap(entity => entity.equipment.map(item => item.type))).toEqual(
    ["stick", "arrow", "book", "birch_planks", "red_concrete"].map(id),
  );
  expect(report.fields).toEqual(["debug_stick", "spectral_arrow", "tipped_arrow", "knowledge_book", "white_bed", "red_bed"].map(item =>
    expect.objectContaining({field: "equipment.Mainhand", reason: expect.stringContaining(id(item))})));
});
