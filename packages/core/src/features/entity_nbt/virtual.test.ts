import { describe, expect, it } from "vitest";
import { readNbtPath } from "../../command/arguments.ts";
import { StringReader } from "../../command/reader.ts";
import { nbt, type NbtTag } from "../../nbt/nbt.ts";
import type { ExecutionHost, RuntimeEntity } from "../../runtime/context.ts";
import { getNbtPath } from "../../runtime/nbt-path.ts";
import { settleLegacyCount, writtenLegacyCount } from "../item/legacy-count.ts";
import { equipmentReadProblem, matchVirtualEntityPath, writeVirtualEntity, unsupportedEntityCondition, unsupportedEntityPath, unsupportedEntityWrite } from "./virtual.ts";

const path = (s: string) => readNbtPath(new StringReader(s));

describe("item components the runtime cannot read (#1190)", () => {
  it("rejects reads, conditions and writes that refer to such a component", () => {
    expect(unsupportedEntityPath(path('equipment.head.components."minecraft:profile".name'))).toBe("item component minecraft:profile cannot be read");
    expect(unsupportedEntityPath(path('Inventory[{components:{"minecraft:lore":[]}}].count'))).toBe("item predicate refers to an unavailable component");
    expect(unsupportedEntityCondition(path('SelectedItem.components."minecraft:trim"'))).toBe("item component minecraft:trim cannot be read");
    expect(unsupportedEntityWrite(path('equipment.head.components."minecraft:profile"'))).toBe("item component minecraft:profile cannot be read");
  });

  it("accepts the components the runtime reads", () => {
    for (const name of ["damage", "enchantment_glint_override", "item_name", "custom_data", "custom_model_data"]) {
      expect(unsupportedEntityPath(path(`SelectedItem.components."minecraft:${name}"`))).toBeUndefined();
      expect(unsupportedEntityPath(path(`Inventory[{components:{"minecraft:${name}":1b}}].count`))).toBeUndefined();
    }
    expect(unsupportedEntityPath(path("equipment.head.components"))).toBeUndefined();
  });
});

describe("writes of a dropped item's stack (#1353)", () => {
  it("accepts whole values and parts whose old value the runtime reads", () => {
    for (const text of ["Item", "Item.id", "Item.count", "Item.components", 'Item.components."minecraft:custom_data".a[0]', 'Item.components."minecraft:lore"[1]', 'Item.components."minecraft:enchantments"']) {
      expect(unsupportedEntityWrite(path(text)), text).toBeUndefined();
    }
    for (const text of ["Item", 'Item.components."minecraft:custom_name"', 'Item.components."minecraft:lore"[0]', 'Item.components."minecraft:custom_data".a']) {
      expect(unsupportedEntityWrite(path(text), true), text).toBeUndefined();
    }
  });

  it("rejects what the runtime would lose or cannot see", () => {
    expect(unsupportedEntityWrite(path("Item.tag.a"))).toBe("writable fields of the Item of a dropped item or a frame are id, count and components");
    expect(unsupportedEntityWrite(path('Item.components."minecraft:enchantments".sharpness'))).toBe("item component minecraft:enchantments cannot be edited in part");
    expect(unsupportedEntityWrite(path('Item.components."minecraft:enchantments"'), true)).toBe("item component minecraft:enchantments cannot be removed");
    expect(unsupportedEntityWrite(path("Item.components"), true)).toBe("write Item.components as a value in the command, or copy the whole Item");
    expect(unsupportedEntityWrite(path("Item.components"), false, true)).toBe("write Item.components as a value in the command, or copy the whole Item");
  });
});

describe("counts written as Count (#1524)", () => {
  const legacy = (text: string) => path(text).map(node => node.kind === "key" && node.key === "count" ? {...node, legacyCount: true as const} : node);

  it("reads them as bytes", () => {
    const host = {readEntityItemNbt: () => ({ok: true, values: [nbt.int(5)]})} as unknown as ExecutionHost;
    const item: RuntimeEntity = {id: "1", type: "minecraft:item", tags: [], dimension: "minecraft:overworld", position: [0, 0, 0], rotation: [0, 0], eyeHeight: 0};
    expect(matchVirtualEntityPath(host, item, legacy("Item.count"))).toEqual({ok: true, values: [nbt.byte(5)]});
    expect(matchVirtualEntityPath(host, item, path("Item.count"))).toEqual({ok: true, values: [nbt.int(5)]});
  });

  it("names the paths that the runtime cannot read or write", () => {
    const slots = (text: string) => [{kind: "key", key: "je2be:legacy_hand_items"} as const, ...path(text).slice(1)];
    expect(unsupportedEntityPath(path("Items[0].count"), "Items[0].Count")).toContain("entity NBT path Items[0].Count is not supported");
    expect(unsupportedEntityWrite(path("SelectedItem.count"))).toBe("Java player NBT cannot be modified");
    for (const text of ["HandItems[0].count", 'HandItems[{id:"minecraft:stone"}]', "HandItems[]"]) expect(unsupportedEntityWrite(slots(text)), text).toContain("whole stack at an index");
    for (const text of ["HandItems", "HandItems[1]"]) expect(unsupportedEntityWrite(slots(text)), text).toBeUndefined();
    for (const type of ["minecraft:armor_stand", undefined]) {
      expect(equipmentReadProblem(slots("HandItems[0].count"), type)).toEqual({warning: expect.stringContaining("only through a filter with the item id")});
    }
    expect(equipmentReadProblem(slots('HandItems[{id:"minecraft:stone"}].count'), "minecraft:armor_stand")).toBeUndefined();
    expect(equipmentReadProblem(slots("HandItems[0]"), "minecraft:armor_stand")).toBeUndefined();
  });

  it("loads the written count as a byte", () => {
    const load = (tag?: NbtTag) => {
      const stack = nbt.compound({count: nbt.int(3)});
      if (tag) stack.value.set("count", writtenLegacyCount(tag)); else stack.value.delete("count");
      return settleLegacyCount(stack) ? stack.value.get("count") : undefined;
    };
    expect([nbt.byte(7), nbt.int(9), nbt.int(260), nbt.float(3.9), {type: "long", value: 2n} as const].map(load)).toEqual([7, 9, 4, 3, 2].map(nbt.int));
    expect([undefined, nbt.byte(0), nbt.byte(-1), nbt.int(200), nbt.string("x")].map(load)).toEqual([undefined, undefined, undefined, undefined, undefined]);
    // An int is a change even when the number stays.
    expect(writtenLegacyCount(nbt.int(5)).type).toBe("long");
  });
});

describe("item fields in the root filter of a condition (#1424)", () => {
  const entity = (type: string): RuntimeEntity => ({id: "1", type, tags: ["a"], dimension: "minecraft:overworld", position: [1, 2, 3], rotation: [0, 0], eyeHeight: 0});
  const stack = nbt.compound({id: nbt.string("minecraft:clock"), count: nbt.int(2)});
  const host = {
    readEntityItemNbt: (_id: string, parts: Parameters<typeof getNbtPath>[1]) => ({ok: true, values: getNbtPath(nbt.compound({Item: stack, SelectedItem: stack}), parts)}),
  } as unknown as ExecutionHost;
  const match = (type: string, text: string): NbtTag[] | string => {
    const result = matchVirtualEntityPath(host, entity(type), path(text));
    return result.ok ? result.values : result.error;
  };

  it("accepts the stacks that nbt= compares and names what it cannot read", () => {
    for (const text of ['{SelectedItem:{id:"minecraft:clock"}}', '{Item:{count:1,components:{"minecraft:custom_data":{a:1}}},Pos:[]}',
      '{Item:{}}.Item.count', '{Inventory:[{Slot:0b}]}', '{equipment:{head:{}}}']) expect(unsupportedEntityCondition(path(text)), text).toBeUndefined();
    for (const [text, reason] of [
      ["{Item:{tag:{a:1}}}", "the root filter cannot read Item.tag"], ["{EnderItems:[]}", "the root filter cannot read EnderItems"],
      ["{Item:{},Brain:{}}", "Brain"], ["{HandItems:[]}", "HandItems"], ['{Item:{}}.Item.components."minecraft:lore"', "minecraft:lore"],
    ] as const) expect(unsupportedEntityCondition(path(text)), text).toContain(reason);
  });

  it("needs every key to match before it reads the rest of the path", () => {
    expect(match("minecraft:item", '{Item:{id:"minecraft:clock"}}')).toHaveLength(1);
    expect(match("minecraft:item", '{Item:{id:"minecraft:apple"}}')).toEqual([]);
    expect(match("minecraft:item", '{Item:{id:"minecraft:clock"},Pos:[1d]}.Item.count')).toEqual([nbt.int(2)]);
    expect(match("minecraft:item", '{Item:{id:"minecraft:clock"},Pos:[9d]}.Item.count')).toEqual([]);
    expect(match("minecraft:item", '{Item:{id:"minecraft:clock"}}.Pos[0]')).toEqual([nbt.double(1)]);
    expect(match("minecraft:item", '{SelectedItem:{}}')).toEqual([]);
    expect(match("minecraft:zombie", "{equipment:{}}")).toContain("cannot read equipment of minecraft:zombie");
  });

  it("judges carried items by the target's type", () => {
    expect(equipmentReadProblem(path("{equipment:{head:{}}}"), "minecraft:player")).toBeUndefined();
    expect(equipmentReadProblem(path("{equipment:{head:{}}}"), undefined)).toHaveProperty("warning");
    expect(equipmentReadProblem(path("{Inventory:[]}"), "minecraft:zombie")).toHaveProperty("rejection");
    expect(equipmentReadProblem(path("{Item:{}}.equipment.head"), "minecraft:cow")).toHaveProperty("rejection");
    expect(equipmentReadProblem(path("{Item:{}}"), "minecraft:cow")).toBeUndefined();
  });
});

describe("Passengers in a condition (#1426)", () => {
  const entity = {id: "1", type: "minecraft:text_display", tags: [], dimension: "minecraft:overworld", position: [1, 2, 3], rotation: [0, 0], eyeHeight: 0} satisfies RuntimeEntity;
  const count = (types: string[], text: string) => {
    const host = {relatedEntities: () => types.map((_, i) => String(i)), entityById: (id: string) => ({...entity, id, type: types[Number(id)]})} as unknown as ExecutionHost;
    const result = matchVirtualEntityPath(host, entity, path(text));
    return result.ok ? result.values.length : result.error;
  };

  it("counts the riders, without the players, which Java does not save", () => {
    for (const text of ["Passengers", "Passengers[0]", "Passengers[-1]", "Passengers[]"]) {
      expect(unsupportedEntityCondition(path(text)), text).toBeUndefined();
      expect([count(["minecraft:villager"], text), count([], text), count(["minecraft:player"], text)], text).toEqual([1, 0, 0]);
    }
    expect(count(["minecraft:villager"], "Passengers[1]")).toBe(0);
  });

  it("does not read what a passenger holds, nor the passengers outside a condition", () => {
    for (const text of ["Passengers[0].id", 'Passengers[{id:"minecraft:villager"}]', "{Passengers:[{}]}"]) expect(unsupportedEntityCondition(path(text)), text).toContain("Passengers");
    expect(unsupportedEntityPath(path("Passengers"))).toContain("Passengers");
  });
});

describe("the whole NBT of a dropped item (#1497)", () => {
  const entity = (type: string): RuntimeEntity => ({id: "1", type, tags: ["a"], dimension: "minecraft:overworld", position: [1, 2, 3], rotation: [0, 0], eyeHeight: 0});
  const stack = nbt.compound({id: nbt.string("minecraft:clock"), count: nbt.int(2)});
  const fields: Record<string, NbtTag> = {Tags: nbt.list("string", [nbt.string("a")]), Fire: nbt.short(0), OnGround: nbt.byte(1)};
  const setup = (item: {success: true; result: number} | {success: false; error: string} = {success: true, result: 1}) => {
    const calls: string[] = [];
    const host = {
      entityUuid: () => [1, 2, 3, 4], entityMotion: () => [0, 0, 0],
      readEntityField: (_id: string, key: string) => key === "PickupDelay" || key === "Age" ? {error: `${key} is unknown`, writable: true}
        : key === "NoGravity" ? {error: "unavailable"} : fields[key] ? {value: fields[key]} : {},
      readEntityItemNbt: () => ({ok: true, values: [stack]}),
      writeEntityItemNbt: () => { calls.push("item"); return item; },
      writeEntityFields: (_id: string, update: object) => { calls.push(...Object.keys(update)); return {success: true, result: 1}; },
      writeEntityTransform: (_id: string, update: object) => { calls.push(...Object.keys(update)); return {success: true, result: 1}; },
    } as unknown as ExecutionHost;
    const merge = (value: Record<string, NbtTag>, type = "minecraft:item") =>
      writeVirtualEntity(host, entity(type), Object.entries(value).map(([key, tag]) => ({path: [{kind: "key", key}], value: tag})), true);
    return {host, calls, merge};
  };

  it("lists the keys the host can read and leaves out the others", () => {
    const result = matchVirtualEntityPath(setup().host, entity("minecraft:item"), []);
    if (!result.ok) throw Error(result.error);
    const [root] = result.values;
    expect(root?.type === "compound" && [...root.value.keys()].sort()).toEqual(["Fire", "Item", "Motion", "OnGround", "Pos", "Rotation", "Tags", "UUID"]);
    expect(matchVirtualEntityPath(setup().host, entity("minecraft:zombie"), [])).toMatchObject({ok: false, error: "unsupported entity NBT: reading an entity's whole NBT is not supported"});
  });

  it("merges the stack first, then the other fields, and keeps the UUID", () => {
    const {calls, merge} = setup(), uuid = (last: number): NbtTag => ({type: "intArray", value: Int32Array.from([1, 2, 3, last])});
    expect(merge({UUID: uuid(9), OnGround: nbt.byte(0), PickupDelay: nbt.short(5), Pos: nbt.list("double", [4, 5, 6].map(nbt.double)), Item: stack})).toEqual({success: true, result: 1});
    expect(calls).toEqual(["item", "pickupDelay", "position"]);
    const same = setup({success: false, error: "nothing changed"});
    expect(same.merge({UUID: uuid(4), OnGround: nbt.byte(1), Fire: nbt.short(0), Item: stack})).toEqual({success: false, error: "nothing changed"});
    expect(same.merge({UUID: uuid(9), Item: stack})).toEqual({success: true, result: 1});
  });

  it("changes nothing when a field or the stack is refused", () => {
    const refused = setup({success: false, error: "unsupported item"});
    expect(refused.merge({PickupDelay: nbt.short(5), Item: stack})).toEqual({success: false, error: "unsupported item"});
    expect(refused.calls).toEqual(["item"]);
    const field = setup();
    expect(field.merge({Tags: nbt.int(1), Item: stack})).toMatchObject({success: false});
    expect(field.merge({Tags: fields.Tags!, Item: stack}, "minecraft:item_frame")).toMatchObject({success: false, error: "unsupported entity NBT: mixed-field item merges cannot be applied atomically"});
    expect(field.calls).toEqual([]);
  });
});
