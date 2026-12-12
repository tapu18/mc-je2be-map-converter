import { expect, it, vi } from "vitest";
import { CommandParser, nbt, serializeCommandIR, serializeStorage, interactionSizeEvent, toCommandIR, type CommandTreeNode } from "@je2be/core";
import * as core from "@je2be/core";
import { interactionDefinition } from "./interaction-pack.ts";

vi.mock("@je2be/core", async (original) => {
  const actual = await original<typeof import("@je2be/core")>();
  return { ...actual, deserializeCommandIR: vi.fn(actual.deserializeCommandIR) };
});

const arg = (parser: string, children?: Record<string, CommandTreeNode>): CommandTreeNode =>
  ({type: "argument", parser, ...(children ? {children} : {executable: true})});
const tree: CommandTreeNode = {type: "root", children: {
  summon: {type: "literal", children: {entity: arg("minecraft:resource", {pos: arg("minecraft:vec3", {nbt: arg("minecraft:nbt_compound_tag")})})}},
  data: {type: "literal", children: {
    merge: {type: "literal", children: {
      entity: {type: "literal", children: {target: arg("minecraft:entity", {nbt: arg("minecraft:nbt_compound_tag")})}},
      storage: {type: "literal", children: {target: arg("minecraft:resource_location", {nbt: arg("minecraft:nbt_compound_tag")})}},
    }},
    modify: {type: "literal", children: {entity: {type: "literal", children: {target: arg("minecraft:entity", {targetPath: arg("minecraft:nbt_path", {
      set: {type: "literal", children: {value: {type: "literal", children: {value: arg("minecraft:nbt_tag")}}}},
    })})}}}},
  }},
}};
const parser = new CommandParser(tree, {textFormat: "snbt"});
const ir = (source: string) => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(parsed.error.message);
  return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(source, parsed.nodes)});
};
const placed = (width?: number, height?: number) => serializeStorage(nbt.compound({
  ...(width !== undefined && {width: nbt.float(width)}), ...(height !== undefined && {height: nbt.float(height)}),
}));
const sizes = (definition: ReturnType<typeof interactionDefinition>) =>
  Object.values(definition["minecraft:entity"].component_groups).map(g => (g as any)["minecraft:collision_box"]).map(({width, height}) => [width, height]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);

it("generates both dimensions together and removes old groups when returning to an earlier size", () => {
  const definition = interactionDefinition({placed: [placed(2.5, 1.5)], commands: []})["minecraft:entity"];
  const groups = definition.component_groups;
  const event = definition.events[interactionSizeEvent(2.5, 1.5)] as {sequence: unknown[]};
  const group = interactionSizeEvent(2.5, 1.5).slice(6);
  expect(groups[group]).toEqual({"minecraft:collision_box": {width: 2.5, height: 1.5}});
  expect(event.sequence).toEqual([{remove: {component_groups: Object.keys(groups)}}, {add: {component_groups: [group]}}]);
  expect(definition.events[interactionSizeEvent(1, 1)]).toBeDefined();
});

it("keeps placed and summoned sizes as pairs instead of the product of all widths and heights", () => {
  const definition = interactionDefinition({
    placed: [placed(2, 3), placed(4), undefined],
    commands: [[ir("summon minecraft:interaction ~ ~ ~ {width:5f,height:6f}"), ir("summon interaction ~ ~ ~ {height:7f}")]],
  });
  expect(sizes(definition)).toEqual([[1, 1], [1, 7], [2, 3], [4, 1], [5, 6]]);
});

it("ignores width and height of other entities, storage and plain NBT", () => {
  const definition = interactionDefinition({placed: [], commands: [[
    ir("summon block_display ~ ~ ~ {width:8f,height:9f}"),
    ir("data merge storage a:b {width:10f,height:11f}"),
    JSON.stringify({data: serializeStorage(nbt.compound({width: nbt.float(12), height: nbt.float(13)}))}),
    serializeStorage(nbt.compound({width: nbt.float(14)})),
  ]]});
  expect(sizes(definition)).toEqual([[1, 1]]);
});

it("combines a single changed axis with the known values of the other axis", () => {
  const definition = interactionDefinition({placed: [placed(0.5, 0.5)], commands: [JSON.stringify([
    ir("summon interaction ~ ~ ~ {width:2f,height:3f}"),
    ir("data modify entity @s width set value 2.5f"),
    ir("data merge entity @s {height:4f}"),
    ir("data merge entity @s {width:6f,height:6f}"),
  ])]});
  expect(sizes(definition)).toEqual([
    [0.5, 0.5], [0.5, 4], [1, 1], [1, 4], [2, 3], [2, 4],
    [2.5, 0.5], [2.5, 1], [2.5, 3], [2.5, 4], [2.5, 6], [6, 4], [6, 6],
  ]);
});

it("decodes only the lines that can size an interaction, in data packs and in nested click commands", () => {
  const lines = [
    ...Array.from({length: 500}, (_, i) => ir(`data merge storage a:b {n:${i},width:3f}`)),
    ...Array.from({length: 500}, (_, i) => ir(`summon block_display ~ ~ ~ {n:${i},width:3f}`)),
  ];
  const sizing = [ir("summon interaction ~ ~ ~ {width:2f,height:3f}"), ir("data merge entity @s {height:4f}")];
  // A click choice keeps its own serialized IR inside the outer line, so its quotes are escaped.
  const text = {kind: "text" as const, format: "snbt" as const, value: nbt.string("x"),
    clicks: {chat: "tellraw @s {}", choices: [{label: "x", permission: "operator" as const, command: ir("summon interaction ~ ~ ~ {width:5f,height:6f}")}]}};
  const click = serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: {source: "tellraw @s x", context: [],
    command: {name: "tellraw", nodes: [{kind: "argument", name: "message", parser: "minecraft:component", start: 11, end: 12, value: text}]}}});
  const decode = vi.mocked(core.deserializeCommandIR).mockClear();
  const datapacks = {schemaVersion: 1, packs: [{name: "big", functions: {"a:many": lines, "a:few": [...sizing, click]}, tags: {}}]};
  expect(sizes(interactionDefinition({placed: [], commands: [{}, datapacks]}))).toEqual([[1, 1], [1, 4], [2, 3], [2, 4], [5, 4], [5, 6]]);
  expect(decode.mock.calls.map(([line]) => line)).toEqual([...sizing, click, text.clicks.choices[0]!.command]);
});
