import { beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({players: new Map<string, unknown>()}));
vi.mock("@minecraft/server", () => ({
  ItemStack: class {}, EnchantmentTypes: {},
  world: {getEntity: (id: string) => fake.players.get(id), getPlayers: () => [...fake.players.values()]},
}));
import { countHeld, heldTotal } from "./clear-count.ts";

type Stack = {typeId: string; amount: number; data?: number};
let queries: string[];
/** Slots by container index, or by equipment slot name. */
function player(id: string, items: Record<string, Stack>): void {
  const command: Record<string, string> = {Feet: "slot.armor.feet", Legs: "slot.armor.legs", Chest: "slot.armor.chest", Head: "slot.armor.head", Offhand: "slot.weapon.offhand"};
  const at = (location: string, slot: number) => {
    const worn = Object.keys(command).find(name => command[name] === location);
    return items[worn ?? (location === "slot.hotbar" ? slot : slot + 9)];
  };
  fake.players.set(id, {
    typeId: "minecraft:player", isValid: true,
    getComponent: (name: string) => name === "minecraft:inventory" ? {container: {size: 36, getItem: (index: number) => items[index]}}
      : name === "minecraft:equippable" ? {getEquipment: (slot: string) => items[slot]} : undefined,
    runCommand: (query: string) => {
      queries.push(query);
      const [, item, data, location, slot] = /\{item=(.*?),data=(.*?),location=(.*?),slot=(\d+)/.exec(query)!;
      const found = at(location!, Number(slot));
      return {successCount: Number(found?.typeId === item && found?.data === Number(data))};
    },
  });
}
beforeEach(() => { fake.players.clear(); queries = []; });

it("counts the items a clear query finds, with equipment and several players (#1316)", () => {
  player("a", {0: {typeId: "minecraft:diamond", amount: 64}, 35: {typeId: "minecraft:diamond", amount: 6}, Offhand: {typeId: "minecraft:diamond", amount: 4}, 3: {typeId: "minecraft:stone", amount: 9}});
  player("b", {Head: {typeId: "minecraft:diamond", amount: 1}});
  expect(countHeld(["a"], "clear @s minecraft:diamond -1 0")).toBe(74);
  expect(countHeld(["a", "b"], 'clear "A B" minecraft:diamond -1 0')).toBe(75);
  expect(countHeld([], "clear @a minecraft:diamond -1 0")).toBe(0);
  expect(queries).toEqual([]);
  expect(heldTotal()).toBe(84);
});

it("tells data variants apart in every slot (#1316)", () => {
  const bed = (data: number, amount = 1) => ({typeId: "minecraft:bed", amount, data});
  player("a", {8: bed(14), 9: bed(0), 35: bed(0), Offhand: bed(14, 2)});
  expect(countHeld(["a"], "clear @s minecraft:bed 0 0")).toBe(2);
  expect(countHeld(["a"], "clear @s minecraft:bed 14 0")).toBe(3);
  expect(queries).toContain("testfor @s[hasitem={item=minecraft:bed,data=14,location=slot.weapon.offhand,slot=0}]");
});

it("does not answer for a player who left (#1316)", () => {
  expect(() => countHeld(["gone"], "clear @s minecraft:diamond -1 0")).toThrow("unavailable");
});
