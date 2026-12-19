import { expect, it, vi } from "vitest";
import { CommandParser, serializeCommandIR, toCommandIR, type CommandTreeNode } from "@je2be/core";
import * as core from "@je2be/core";
import { collectDisplayModels } from "./display-pack.ts";

vi.mock("@je2be/core", async (original) => {
  const actual = await original<typeof import("@je2be/core")>();
  return { ...actual, deserializeCommandIR: vi.fn(actual.deserializeCommandIR) };
});

const literal = (children?: Record<string, CommandTreeNode>): CommandTreeNode => ({type: "literal", ...(children ? {children} : {executable: true})});
const arg = (parser: string, children?: Record<string, CommandTreeNode>): CommandTreeNode =>
  ({type: "argument", parser, ...(children ? {children} : {executable: true})});
const root: CommandTreeNode = {type: "root", children: {
  summon: literal({entity: arg("minecraft:resource", {pos: arg("minecraft:vec3", {nbt: arg("minecraft:nbt_compound_tag")})})}),
  data: literal({
    merge: literal({entity: literal({target: arg("minecraft:entity", {nbt: arg("minecraft:nbt_compound_tag")})})}),
    modify: literal({entity: literal({target: arg("minecraft:entity", {targetPath: arg("minecraft:nbt_path", {set: literal({value: literal({value: arg("minecraft:nbt_tag")})})})})})}),
  }),
  execute: literal({run: {type: "literal"}}),
  function: literal({name: arg("minecraft:function")}),
}};
const parser = new CommandParser(root, {textFormat: "snbt"});
const line = (source: string) => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
  return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(source, parsed.nodes)});
};
const block = (id: string) => `{block_state:{id:"minecraft:${id}"}}`;

it("decodes only the lines that can show a model (#936)", () => {
  const read = [
    `summon minecraft:block_display ~ ~ ~ ${block("stone")}`,
    `execute run summon minecraft:block_display ~ ~ ~ ${block("dirt")}`,
    `data merge entity @s ${block("cobblestone")}`,
    'data modify entity @s block_state set value {id:"minecraft:oak_planks"}',
  ].map(line);
  const skipped = ["function demo:a", "data merge entity @s {Glowing:1b}", "execute run function demo:b"].map(line);
  const decode = vi.mocked(core.deserializeCommandIR);
  decode.mockClear();
  const collect = (lines: string[]) => collectDisplayModels([], {}, {schemaVersion: 1, packs: [{functions: {"demo:main": lines}, tags: {}}]});
  const result = collect([...skipped, ...read]);
  expect(decode.mock.calls.map(([json]) => json)).toEqual(read);
  expect(result.catalog.find(({kind}) => kind === "block_display")!.models).toHaveLength(4);
  expect(result).toEqual(collect(read));
});
