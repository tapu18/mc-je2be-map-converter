// Which writes of a dropped item's stack the runtime accepts and what the report says, with the fixed Java grammar (#1353).
// The behavior itself is compared with Java in scenarios/datapack/dropped-item-write.json.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  blockItemWarnings, CommandParser, entityItemValueRejection, evaluatesInRuntime, functionHostProfile, itemCommandRejection, itemWriteReplaces, itemWriteWarnings, MappingLookup,
  prepareItemBlocks, runtimeLineRejection, toCommandIR, type CommandTreeNode,
} from "@je2be/core";
import { paths } from "./paths.ts";

describe.skipIf(!existsSync(paths.commandsReport) || !existsSync(paths.mappings))("writes of a dropped item's stack", () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt", version: "26.3"});
  const mappings = new MappingLookup(JSON.parse(readFileSync(paths.mappings, "utf8")));
  const parse = (line: string) => {
    const parsed = parser.parse(line);
    if (!parsed.ok) throw Error(`${line}: ${parsed.error.message}`);
    const ir = toCommandIR(line, parsed.nodes);
    prepareItemBlocks(ir, mappings);
    return ir;
  };
  const rejection = (line: string) => {
    const ir = parse(line);
    return runtimeLineRejection(ir, functionHostProfile, {mappings})?.error ?? itemCommandRejection(ir, mappings) ?? entityItemValueRejection(ir, mappings);
  };
  const item = "@e[type=item,limit=1]";

  it("accepts whole stacks, fields and parts of readable components", () => {
    for (const line of [
      `data modify entity ${item} Item set from entity @e[type=item_frame,limit=1] Item`,
      `data modify entity ${item} Item set value {id:"minecraft:stick",count:2,components:{"minecraft:can_break":{blocks:"minecraft:stone"}}}`,
      `data modify entity ${item} Item.components."minecraft:lore" append value "x"`,
      `data modify entity ${item} Item.components."minecraft:lore"[0] set value {text:"x",color:"red"}`,
      `data modify entity ${item} Item.components."minecraft:custom_data" merge value {a:1}`,
      `data merge entity ${item} {Item:{count:3}}`, `data remove entity ${item} Item.components."minecraft:custom_name"`,
      `item replace entity ${item} contents with stick[custom_name="x"] 3`, `item replace entity ${item} contents from entity @s weapon.mainhand`, `item replace entity ${item} container.0 with stick`,
    ]) {
      expect(rejection(line), line).toBeUndefined();
      expect(evaluatesInRuntime(parse(line)), line).toBe(true);
      expect(itemWriteWarnings(parse(line)), line).toEqual([itemWriteReplaces]);
    }
    const store = parse(`execute store result entity ${item} Item.count int 1 run time query gametime`);
    expect(runtimeLineRejection(store, functionHostProfile, {mappings})).toBeUndefined();
    expect(itemWriteWarnings(store)).toEqual([itemWriteReplaces]);
  });

  it("rejects values and paths it cannot represent, and frames", () => {
    for (const [line, reason] of [
      [`data modify entity ${item} Item set value {id:"minecraft:nope"}`, "no unambiguous Bedrock item mapping for minecraft:nope"],
      [`data modify entity ${item} Item.components."minecraft:enchantments".sharpness set value 2`, "cannot be edited in part"],
      [`data modify entity ${item} Item.components set from storage a:b c`, "copy the whole Item"],
      [`execute store result entity ${item} Item int 1 run time query gametime`, "numeric stores need"],
      ["data modify entity @e[type=item_frame,limit=1] Item.count set value 2", "Bedrock cannot put an item into a frame"],
      ["data merge entity @e[type=item_frame,limit=1] {Item:{count:2}}", "Bedrock cannot put an item into a frame"],
      ["execute store result entity @e[type=item_frame,limit=1] Item.count int 1 run time query gametime", "Bedrock cannot put an item into a frame"],
      ["item replace entity @e[type=item_frame] contents with stick", "額縁に中身を入れることはできない"],
    ] as const) expect(rejection(line), line).toContain(reason);
    expect(rejection("data remove entity @e[type=item_frame,limit=1] Item")).toBeUndefined();
  });

  it("reports lost item effects, and follows the type of @s", () => {
    expect(blockItemWarnings(parse(`data merge entity ${item} {Item:{id:"minecraft:stick",components:{"minecraft:max_stack_size":3}}}`))).toHaveLength(1);
    const line = "data modify entity @s Item.count set value 2";
    expect(itemWriteWarnings(parse(`execute as @e[type=item] run ${line}`))).toEqual([itemWriteReplaces]);
    for (const open of [line, `execute as @e[tag=a] run ${line}`, "item replace entity @e[tag=a] contents with stick"]) {
      expect(itemWriteWarnings(parse(open)), open).toEqual([expect.stringContaining("the line fails for item frames")]);
    }
    for (const none of ["item replace entity @s container.0 with stick", "data remove entity @s Item", "data get entity @s Item", "item replace entity @s weapon.mainhand with stick", "item replace entity @s weapon.mainhand from entity @e[type=item,limit=1] contents"]) {
      expect(itemWriteWarnings(parse(none)), none).toEqual([]);
    }
  });
});
