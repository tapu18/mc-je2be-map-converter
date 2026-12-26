import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CommandParser, entityNbtRejection, executeCommand, functionHostProfile, nbt, RuntimeState, runtimeLineRejection, setIrTextFormat, toCommandIR, type CommandTreeNode, type NbtTag } from "@je2be/core";
import type { EntityField } from "@je2be/core/host";
import { paths } from "./paths.ts";

type TextFormat = "snbt" | "json";
const tree = JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode;
const parse = (source: string, textFormat: TextFormat = "snbt") => {
  const parsed = new CommandParser(tree, { textFormat }).parse(source);
  if (!parsed.ok) throw Error(parsed.error.message);
  const ir = toCommandIR(source, parsed.nodes);
  setIrTextFormat(ir, textFormat);
  return ir;
};

/** One entity whose `data` and `Tags` the commands edit in place (#946). */
function world(type = "minecraft:marker", tags = ["a", "b"]) {
  const fields: Partial<Record<EntityField, NbtTag>> = { data: nbt.compound({}), Tags: nbt.list("string", tags.map(nbt.string)), Fire: nbt.short(0) };
  let writes = 0;
  const state = new RuntimeState({
    entities: () => [{ id: "a", type, tags: [], position: [0, 0, 0], dimension: "minecraft:overworld", eyeHeight: 0, rotation: [0, 0] }],
    readBlock: () => undefined,
    readEntityField: (_id, key) => {
      const value = fields[key];
      return value ? { value } : {};
    },
    writeEntityFields: (_id, update) => {
      writes++;
      if (update.data) fields.data = update.data;
      if (update.tags) fields.Tags = nbt.list("string", update.tags.map(nbt.string));
      return { success: true, result: 1 };
    },
  });
  const modify = (rest: string, textFormat?: TextFormat) => executeCommand(state, parse(`data modify entity @e[limit=1] ${rest}`, textFormat));
  return { modify, state, writes: () => writes, tags: () => (fields.Tags!.value as NbtTag[]).map(tag => tag.value), data: () => fields.data };
}
const ok = (result: number) => ({ success: true, result });

it("edits lists and compounds inside marker data", () => {
  const { modify, state, data } = world();
  expect(modify("data set value {list:[2],rows:[{v:[1]},{v:[]}],o:{a:1}}")).toEqual(ok(1));
  expect(executeCommand(state, parse("data modify storage a:b many set value [5,6]")).success).toBe(true);
  for (const [line, count] of [
    ["data.list append value 3", 1], ["data.list prepend value 1", 1], ["data.list insert -2 value 9", 1],
    ["data.list append from storage a:b many[]", 1], ["data.list prepend from entity @e[limit=1] data.o.a", 1],
    ["data.rows[].v append value 7", 2], ["data.o merge value {b:2}", 1], ["data.new.list append value 1", 1],
  ] as const) expect(modify(line), line).toEqual(ok(count));
  const ints = (...values: number[]) => nbt.list("int", values.map(nbt.int));
  expect(data()).toEqual(nbt.compound({
    list: ints(1, 1, 2, 9, 3, 5, 6), rows: nbt.list("compound", [nbt.compound({ v: ints(1, 7) }), nbt.compound({ v: ints(7) })]),
    o: nbt.compound({ a: nbt.int(1), b: nbt.int(2) }), new: nbt.compound({ list: ints(1) }),
  }));
});

it("leaves the entity alone when nothing changes or a selected tag cannot take the edit", () => {
  const { modify, writes } = world();
  modify("data set value {list:[1],array:[I;1],o:{a:1},rows:[{v:[1]},{v:{w:1}}]}");
  const before = writes();
  for (const [line, error] of [
    ["data.o merge value {a:1}", "nothing changed"], ["data.o merge value 1", "merge values must be compounds"],
    ["data.list append from storage a:b missing", "source path missing"],
    ["data.o append value 1", "expected a list at the target path"], ["data.rows[].v append value 1", "expected a list at the target path"],
    ["data.rows[].v merge value {z:1}", "expected a compound at the target path"],
    ["data.list insert 2 value 1", "invalid list index: 2"], ["data.list insert -3 value 1", "invalid list index: -3"],
    ["data.array insert 2 value 1", "invalid list index: 2"], ["data.array append value \"x\"", "nothing changed"],
    ["Tags merge value {a:1}", "expected a compound at the target path"],
  ] as const) expect(modify(line), line).toEqual({ success: false, error });
  expect(writes()).toBe(before);
});

it("mixes list types only for the versions that allow it", () => {
  const { modify } = world();
  modify("data set value {list:[1]}");
  expect(modify("data.list append value \"x\"", "json")).toEqual({ success: false, error: "nothing changed" });
  expect(modify("data.list append value \"x\"", "snbt")).toEqual(ok(1));
});

it("edits Tags as Java loads them", () => {
  const { modify, tags, writes } = world();
  for (const [line, expected] of [
    ["append value \"c\"", ["a", "b", "c"]], ["prepend value \"z\"", ["z", "a", "b", "c"]], ["insert 1 value \"y\"", ["z", "y", "a", "b", "c"]],
    // A duplicate and a skipped element still count as a change to the NBT.
    ["append value \"a\"", ["z", "y", "a", "b", "c"]], ["append value 5", ["z", "y", "a", "b", "c"]], ["prepend value {a:1}", ["z", "y", "a", "b", "c"]],
  ] as const) {
    expect(modify(`Tags ${line}`), line).toEqual(ok(1));
    expect(tags(), line).toEqual(expected);
  }
  const before = writes();
  for (const tag of ["", "x".repeat(256)]) {
    expect(modify(`Tags append value "${tag}"`)).toEqual({ success: false, error: "unsupported entity NBT: Bedrock tags must be nonempty and shorter than 256 characters" });
  }
  expect(writes()).toBe(before);
  const full = world("minecraft:pig", Array.from({ length: 1024 }, (_, i) => `t${i}`));
  expect(full.modify("Tags append value \"more\"")).toEqual({ success: false, error: "Tags: Java supports at most 1024 distinct tags" });
});

it("still rejects the other fields and player NBT with a reason", () => {
  for (const path of ["Rotation", "Pos", "Fire", "CustomName", "Owner"]) {
    expect(entityNbtRejection(parse(`data modify entity @e[limit=1] ${path} append value 1`)), path).toMatch(/^unsupported entity NBT: ./);
  }
  expect(world("minecraft:player").modify("Tags append value \"c\"")).toEqual({ success: false, error: "player NBT cannot be modified" });
});

it("accepts only the block source paths that the host exposes (#967)", () => {
  const rejection = (edit: string) => runtimeLineRejection(parse(`data modify entity @e[limit=1] ${edit}`), functionHostProfile);
  for (const edit of [
    "CustomName set from block 0 0 0 Items[0].id", "Motion[2] set from block 0 0 0 Items[0].count", "Pos[0] set from block 0 0 0 is_waxed", "Motion[2] set from block ~ ~ ~ x",
    "Tags append from block 0 0 0 Items[0].id", "Tags insert 0 from block 0 0 0 Items[0].id", "CustomName set string block 0 0 0 Items[0].id 0 3",
    "CustomName set from block 0 0 0 Items[0].components.\"minecraft:item_name\"", "data.x set from storage a:b CustomName",
  ]) expect(rejection(edit), edit).toBeUndefined();
  const customName = "item component minecraft:custom_name cannot be read from a Bedrock container";
  for (const [edit, reason] of [
    ["CustomName set from block 0 0 0 CustomName", "block key CustomName is not exposed"],
    ["CustomName set string block 0 0 0 CustomName 0 3", "block key CustomName is not exposed"],
    ["Tags set from block 0 0 0 Items[0].components.\"minecraft:custom_name\"", customName],
    ["Tags append from block 0 0 0 Items[0].components.\"minecraft:custom_name\"", customName],
    ["Tags insert 0 from block 0 0 0 Items[0].tag", "item key tag is not exposed"],
  ] as const) expect(rejection(edit), edit).toEqual({ kind: "entityNbt", error: `unsupported entity NBT: block source: ${reason}` });
});
