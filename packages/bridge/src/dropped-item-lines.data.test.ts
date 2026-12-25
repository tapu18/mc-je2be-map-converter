// Which writes of the stack of a dropped item (#1353) or a frame (#1417) the runtime accepts and what the report says, with the
// fixed Java grammar. The behavior is compared with Java in scenarios/datapack/dropped-item-write.json and frame-item-write.json.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  blockItemWarnings, CommandParser, entityItemValueRejection, evaluatesInRuntime, functionHostProfile, itemCommandRejection, itemWriteFrameTypes, itemWriteReplaces, itemWriteWarnings, wholeItemRead, wholeItemReadWarnings, MappingLookup,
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

  it("accepts the whole NBT of a target that the line names as a dropped item (#1497)", () => {
    for (const line of [`data get entity ${item}`, "execute if entity @s[type=item] run data modify storage a:b c set from entity @s",
      "execute as @e[type=item] at @s run data modify storage a:b c set from entity @s", `data modify entity ${item} {} merge from entity ${item}`]) {
      expect(rejection(line), line).toBeUndefined();
      expect(wholeItemReadWarnings(parse(line)), line).toEqual([wholeItemRead]);
    }
    for (const line of ["data get entity @s", "data get entity @e[limit=1]", "data get entity @e[type=zombie,limit=1]", "data get entity @p",
      "execute as @e[type=item] on origin run data get entity @s", "execute unless entity @s[type=item] run data get entity @s"]) {
      expect(rejection(line), line).toContain("whole NBT is not supported");
      expect(wholeItemReadWarnings(parse(line)), line).toEqual([]);
    }
    expect(wholeItemReadWarnings(parse(`data get entity ${item} Item`))).toEqual([]);
  });

  it("accepts a stack with other fields in a merge into a dropped item (#1497)", () => {
    const value = '{Item:{id:"minecraft:stick",count:1},PickupDelay:0s,UUID:[I;1,2,3,4]}';
    expect(rejection(`data merge entity ${item} ${value}`)).toBeUndefined();
    expect(rejection(`data merge entity @e[type=item_frame,limit=1] ${value}`)).toContain("mixed-field");
    const copy = (target: string) => itemWriteWarnings(parse(`data modify entity ${target} {} merge from storage a:b c`));
    expect(copy(item)).toEqual([itemWriteReplaces]);
    expect(copy("@s")).toEqual([]);
  });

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

  it("rejects values and paths it cannot represent", () => {
    for (const [line, reason] of [
      [`data modify entity ${item} Item set value {id:"minecraft:nope"}`, "no unambiguous Bedrock item mapping for minecraft:nope"],
      [`data modify entity ${item} Item.components."minecraft:enchantments".sharpness set value 2`, "cannot be edited in part"],
      [`data modify entity ${item} Item.components set from storage a:b c`, "copy the whole Item"],
      [`execute store result entity ${item} Item int 1 run time query gametime`, "numeric stores need"],
      ['data modify entity @e[type=item_frame,limit=1] Item set value {id:"minecraft:nope"}', "no unambiguous Bedrock item mapping for minecraft:nope"],
    ] as const) expect(rejection(line), line).toContain(reason);
  });

  it("accepts banners with patterns, and reports where these do not show (#1468)", () => {
    const patterns = '"minecraft:banner_patterns":[{color:"lime",pattern:"minecraft:rhombus"}]';
    const line = `data modify entity @e[type=glow_item_frame,limit=1] Item set value {id:"minecraft:white_banner",count:1,components:{${patterns},"minecraft:tooltip_display":{hidden_components:["minecraft:banner_patterns"]}}}`;
    expect(rejection(line)).toBeUndefined();
    expect(blockItemWarnings(parse(line))).toEqual(["アイテムの見た目: minecraft:tooltip_display は BE で再現しない"]);
    expect(blockItemWarnings(parse(line.replace("glow_item_frame", "item")))).toEqual([expect.stringContaining("minecraft:banner_patterns の柄は")]);
    expect(rejection(`data modify block 0 0 0 Items append value {Slot:0b,id:"minecraft:red_banner",components:{${patterns}}}`)).toBeUndefined();
    for (const components of ['"minecraft:banner_patterns":[{color:"lime",pattern:"a:b"}]', '"minecraft:base_color":"lime"']) {
      expect(rejection(line.replace(/components:.*$/, `components:{${components}}}`))).toContain("この値で再現できない");
    }
  });

  it("accepts the same writes for frames, and reports only types that come from elsewhere", () => {
    const frame = "@e[type=glow_item_frame,limit=1]";
    for (const [line, warnings] of [
      [`data modify entity ${frame} Item set value {id:"minecraft:barrier",count:1,components:{"minecraft:custom_data":{entity:"item"}}}`, []],
      [`data modify entity ${frame} Item.id set value "minecraft:air"`, []], [`data modify entity ${frame} Item.components."minecraft:custom_data".UUID set from entity @s UUID`, []],
      [`data merge entity ${frame} {Item:{count:2}}`, []], [`data remove entity ${frame} Item`, []], [`execute store result entity ${frame} Item.count int 1 run time query gametime`, []],
      [`loot replace entity ${frame} container.0 loot a:b`, []], [`loot replace entity ${frame} contents loot a:b`, []], [`item replace entity ${frame} contents with stick`, []],
      [`item replace entity ${frame} container.0 from entity @p weapon.mainhand`, [itemWriteFrameTypes]], [`data modify entity ${frame} Item set from storage a:b c`, [itemWriteFrameTypes]],
    ] as const) {
      expect(rejection(line), line).toBeUndefined();
      expect(itemWriteWarnings(parse(line)), line).toEqual(warnings);
    }
  });

  it("reports lost item effects, and follows the type of @s", () => {
    expect(blockItemWarnings(parse(`data merge entity ${item} {Item:{id:"minecraft:stick",components:{"minecraft:max_stack_size":3}}}`))).toHaveLength(1);
    const line = "data modify entity @s Item.count set value 2";
    expect(itemWriteWarnings(parse(`execute as @e[type=item] run ${line}`))).toEqual([itemWriteReplaces]);
    for (const open of [line, `execute as @e[tag=a] run ${line}`, "item replace entity @e[tag=a] contents with stick"]) {
      expect(itemWriteWarnings(parse(open)), open).toEqual([itemWriteReplaces]);
    }
    expect(itemWriteWarnings(parse("data modify entity @s Item set from storage a:b c"))).toEqual([itemWriteFrameTypes, itemWriteReplaces]);
    for (const none of ['data modify entity @s Item.id set value "minecraft:air"', "data modify entity @s Item set value {}", "item replace entity @s container.0 with stick", "data remove entity @s Item", "data get entity @s Item", "item replace entity @s weapon.mainhand with stick", "item replace entity @s weapon.mainhand from entity @e[type=item,limit=1] contents"]) {
      expect(itemWriteWarnings(parse(none)), none).toEqual([]);
    }
  });
});
