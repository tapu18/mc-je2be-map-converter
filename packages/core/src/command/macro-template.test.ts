import { expect, it } from "vitest";
import { CommandParser, type CommandTreeNode } from "./parser.ts";
import { compileMacroTemplate, probeMacroTemplate } from "./macro-template.ts";
import { expandMacro } from "./macro-arguments.ts";
import { nbt } from "../nbt/nbt.ts";

const tree: CommandTreeNode = { type: "root", children: { say: { type: "literal", children: { message: { type: "argument", parser: "minecraft:message", executable: true } } } } };
const parser = new CommandParser(tree, { textFormat: "json" });

it("maps repeated holes inside an argument back to the template", () => {
  const result = probeMacroTemplate(parser, "$say hello-$(a)-$(a)", "x");
  expect(result?.holes).toEqual([
    { name: "a", start: 11, end: 15, argument: "message", parser: "minecraft:message", offset: 6 },
    { name: "a", start: 16, end: 20, argument: "message", parser: "minecraft:message", offset: 8 },
  ]);
});

it("does not claim that a hole in a command literal is an argument", () => {
  expect(probeMacroTemplate(parser, "$$(command) hello", "say")).toBeUndefined();
});

const clearParser = new CommandParser({type: "root", children: { clear: {type: "literal", children: {
  targets: {type: "argument", parser: "minecraft:entity", children: {
    item: {type: "argument", parser: "minecraft:item_predicate", executable: true},
  }},
}}}}, {version: "26.3", textFormat: "snbt"});
const compileClear = (predicate: string) => compileMacroTemplate(clearParser, "$clear @s " + predicate, "26.3");

it("limits item predicate holes to custom_data values with a fixed item ID and keys", () => {
  expect(compileClear('book[custom_data~{id:"$(id)",room:$(room)}]').ok).toBe(true);
  expect(compileClear('$(item)[custom_data~{id:"$(id)"}]')).toMatchObject({ok: false, reason: expect.stringContaining("dynamic item ID requires an ID mapping")});
  expect(compileClear("book[custom_data~{$(key):1}]")).toMatchObject({ok: false, reason: expect.stringContaining("top-level custom_data value")});
  expect(compileClear("book[custom_data~$(data)]")).toMatchObject({ok: false, reason: expect.stringContaining("single custom_data~ compound")});
});

it("rejects substitutions that change fixed keys or tests even when the result parses as an item predicate", () => {
  const result = compileClear('book[custom_data~{id:"$(id)",room:$(room)}]');
  if (!result.ok) throw new Error(result.reason);
  const expand = (id: string, room: string) => expandMacro(result.ir, nbt.compound({id: nbt.string(id), room: nbt.string(room)}));
  expect(expand("a b", "12")).toMatchObject({ok: true, ir: {source: 'clear @s book[custom_data~{id:"a b",room:12}]'}});
  expect(expand('a",extra:"b', "12")).toMatchObject({ok: false, reason: expect.stringContaining("stay inside one custom_data value")});
  expect(expand("a", "12},!custom_data|custom_data~{room:13")).toMatchObject({ok: false, reason: expect.stringContaining("stay inside one custom_data value")});
});

it("expands holes inside score holder selectors and keeps single holders single like Java (#941)", () => {
  const objective: CommandTreeNode = {type: "argument", parser: "minecraft:objective", executable: true};
  const holder = (amount: string, children: Record<string, CommandTreeNode>): CommandTreeNode =>
    ({type: "argument", parser: "minecraft:score_holder", properties: {amount}, children});
  const scores = new CommandParser({type: "root", children: {
    set: {type: "literal", children: {targets: holder("multiple", {objective})}},
    get: {type: "literal", children: {target: holder("single", {objective})}},
  }}, {version: "26.3", textFormat: "snbt"});
  const expand = (line: string, value: string) => {
    const result = compileMacroTemplate(scores, line, "26.3");
    if (!result.ok) throw Error(result.reason);
    return expandMacro(result.ir, nbt.compound({v: nbt.string(value)}));
  };
  expect(expand("$set @a[scores={ID=$(v)}] votes", "2..")).toMatchObject({ok: true, ir: {source: "set @a[scores={ID=2..}] votes"}});
  expect(expand("$set $(v) votes", "@e[tag=a]").ok).toBe(true);
  expect(expand("$set @a[scores={ID=$(v)}] votes", "x").ok).toBe(false);
  for (const value of ["@s", "@p", "@e[limit=1]", "#name"]) expect(expand("$get $(v) votes", value), value).toMatchObject({ok: true});
  for (const value of ["@a", "@e[tag=a]", "@n[limit=2]"]) {
    expect(expand("$get $(v) votes", value), value).toMatchObject({ok: false, reason: expect.stringContaining("only one score holder")});
  }
});
