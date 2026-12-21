// #1014: item replace on mobs goes through replaceitem, which succeeds even when the slot refuses the item.
import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({entities: new Map<string, unknown>()}));
vi.mock("@minecraft/server", () => ({
  ItemStack: class {
    typeId: string; amount = 1; maxAmount = 64; isStackable = false; nameTag: string | undefined;
    durability = {damage: 0, maxDurability: 100, unbreakable: false};
    constructor(type: string) { this.typeId = type; }
    clone() { return this; }
    getComponent(name: string) { return name === "minecraft:durability" ? this.durability : undefined; }
    getRawLore() { return []; }
    getDynamicPropertyIds() { return []; }
    getCanDestroy() { return []; }
    getCanPlaceOn() { return []; }
  },
  EnchantmentTypes: {},
  world: {getEntity: (id: string) => fake.entities.get(id)},
}));
import type { StackSpec } from "@je2be/core/host";
import { itemCommands } from "./item-command.ts";

const execute = itemCommands(new Map([["minecraft:iron_helmet", "minecraft:iron_helmet"]]), () => { throw Error("no dimension"); });
let commands: string[], accepts: boolean;
beforeEach(() => {
  commands = []; accepts = true;
  for (const type of ["armor_stand", "villager_v2", "cow"]) fake.entities.set(type, {
    typeId: "minecraft:" + type, isValid: true,
    // Bedrock's villager has an inventory that Java does not address as container slots.
    getComponent: (name: string) => name === "minecraft:inventory" && type === "villager_v2"
      ? {container: {size: 8, setItem: () => { throw Error("wrote the villager inventory"); }}} : undefined,
    runCommand: (command: string) => {
      commands.push(command);
      return {successCount: Number(!command.startsWith("testfor") || accepts)};
    },
  });
});
const replace = (entity: string, slots: string[], spec: Partial<StackSpec> = {}) =>
  execute({kind: "replace", to: {entities: [entity], slots}, source: {id: "minecraft:iron_helmet", amount: 1, ...spec} as StackSpec});

describe("item replace on mob equipment (#1014)", () => {
  it("writes the first slot of a range, with the damage", () => {
    expect(replace("armor_stand", ["armor.head", "armor.chest"], {damage: 5})).toEqual({success: true, result: 1});
    expect(commands).toEqual(["replaceitem entity @s slot.armor.head 0 minecraft:iron_helmet 1 5",
      "testfor @s[hasitem={item=minecraft:iron_helmet,location=slot.armor.head,quantity=1}]"]);
  });
  it("fails when the slot keeps its old item", () => {
    accepts = false;
    expect(replace("armor_stand", ["armor.feet"])).toMatchObject({success: false});
  });
  it("does not drop components silently", () => {
    expect(() => replace("armor_stand", ["armor.head"], {name: "Crown"} as Partial<StackSpec>)).toThrow("cannot write item components");
    expect(commands).toEqual([]);
  });
  it("has no container slots on a villager", () => {
    expect(replace("villager_v2", ["container.0"])).toMatchObject({success: false});
  });
  it("leaves unmeasured types unsupported", () => {
    expect(() => replace("cow", ["armor.head"])).toThrow("cannot address armor.head");
  });
});
