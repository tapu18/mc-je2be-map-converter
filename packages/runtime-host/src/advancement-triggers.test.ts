import { beforeEach, expect, it, vi } from "vitest";

// The event boundary of the block use and durability triggers (#897, #1039). The simulated player cannot raise every
// case in BDS (an empty hand, a sneaking player with a tool), so these cases fix how the host reads the events.
type Listener = (event: unknown) => void;
const fake = vi.hoisted(() => {
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const signals = (phase: string) => new Proxy({}, {get: (_, name) => ({
    subscribe: (listener: (event: unknown) => void) => { listeners.set(`${phase}.${String(name)}`, [...listeners.get(`${phase}.${String(name)}`) ?? [], listener]); },
  })});
  return {listeners, tick: 100, afterEvents: signals("after"), beforeEvents: signals("before")};
});
vi.mock("@minecraft/server", () => ({
  system: {get currentTick() { return fake.tick; }, run: () => {}},
  world: {afterEvents: fake.afterEvents, beforeEvents: fake.beforeEvents},
  EquipmentSlot: {Offhand: "Offhand", Mainhand: "Mainhand"}, EntityHealCause: {TotemOfUndying: "TotemOfUndying"},
}));
vi.mock("./interaction.ts", () => ({recordInteraction: vi.fn()}));
vi.mock("./item-nbt.ts", () => ({predicateComponents: () => undefined}));
vi.mock("@je2be/core/host", async original => ({...await original<typeof import("@je2be/core/host")>(),
  advancementGrants: vi.fn(() => [])}));
import { advancementGrants, type AdvancementEvent } from "@je2be/core/host";
import { registerAdvancementTriggers } from "./advancement-triggers.ts";
import type { RuntimeSession } from "./host.ts";
import { StartupQueue } from "./startup-queue.ts";

const halt = vi.fn();
const session = {state: {advancements: {crafts: new Map()}}, halt} as unknown as RuntimeSession;
const fire = (name: string, event: unknown) => { for (const listener of fake.listeners.get(name) as Listener[]) listener(event); };
/** The trigger, the tool and the wear of each event, in order. */
const events = () => vi.mocked(advancementGrants).mock.calls.map(([, event]: [unknown, AdvancementEvent]) =>
  [event.trigger, event.item?.id, ...(event.wear ? [event.wear] : [])]);

function player(sneaking = false) {
  return {id: "p", typeId: "minecraft:player", name: "Alice", isValid: true, isSneaking: sneaking, selectedSlotIndex: 0,
    location: {x: 0, y: 0, z: 0}, dimension: {id: "minecraft:overworld"}, getTags: () => [], getRotation: () => ({x: 0, y: 0}),
    getComponent: (_: string): unknown => undefined};
}
function stack(id: string, amount = 1, durability?: {damage: number; maxDurability: number}) {
  return {typeId: "minecraft:" + id, amount, maxAmount: durability ? 1 : 64,
    getComponent: (name: string) => name === "minecraft:durability" ? durability : undefined};
}
const block = (id: string) => ({typeId: "minecraft:" + id, x: 8, y: 80, z: 10});
const use = (p: ReturnType<typeof player>, on: string, before?: ReturnType<typeof stack>, after = before) =>
  fire("after.playerInteractWithBlock", {player: p, block: block(on), beforeItemStack: before, itemStack: after});
const change = (p: ReturnType<typeof player>, before?: ReturnType<typeof stack>, after?: ReturnType<typeof stack>, slot = 0) =>
  fire("after.playerInventoryItemChange", {player: p, slot, beforeItemStack: before, itemStack: after});

beforeEach(() => {
  fake.listeners.clear();
  // The host keeps the tick of each player's last action across the tests.
  fake.tick += 1000;
  vi.clearAllMocks();
  registerAdvancementTriggers(() => session, new StartupQueue());
});

it("reads an empty hand on a block that uses itself as default_block_use and any_block_use without a tool", () => {
  use(player(), "crafting_table");
  expect(events()).toEqual([["default_block_use", undefined], ["any_block_use", undefined]]);
});

it("gives any_block_use the held stack whichever of the other two triggers the use is", () => {
  // Bedrock reports the use of the block itself: Java gives default_block_use no tool.
  use(player(), "crafting_table", stack("stick"));
  // The block does not use itself, the stack changed, or the player sneaks: the item is used.
  use(player(), "stone", stack("dirt"));
  use(player(), "ender_chest", stack("dirt", 2), stack("dirt", 1));
  use(player(true), "crafting_table", stack("dirt", 2));
  expect(events()).toEqual([
    ["default_block_use", undefined], ["any_block_use", "minecraft:stick"],
    ["item_used_on_block", "minecraft:dirt"], ["any_block_use", "minecraft:dirt"],
    ["item_used_on_block", "minecraft:dirt"], ["any_block_use", "minecraft:dirt"],
    ["item_used_on_block", "minecraft:dirt"], ["any_block_use", "minecraft:dirt"],
  ]);
});

it("reads an empty hand of a sneaking player as default_block_use", () => {
  use(player(true), "crafting_table");
  expect(events()).toEqual([["default_block_use", undefined], ["any_block_use", undefined]]);
});

it("reads the wear of the held tool in the tick of the player's action", () => {
  const p = player(), sword = (damage: number) => stack("iron_sword", 1, {damage, maxDurability: 250});
  // A bow and a fishing rod wear when they are released and used.
  const bow = (damage: number) => stack("bow", 1, {damage, maxDurability: 384});
  fire("after.itemReleaseUse", {source: p, itemStack: bow(0)});
  change(p, bow(0), bow(1));
  fake.tick++;
  const rod = (damage: number) => stack("fishing_rod", 1, {damage, maxDurability: 64});
  fire("after.itemUse", {source: p, itemStack: rod(0)});
  change(p, rod(0), rod(2));
  fake.tick++;
  fire("after.entityHitEntity", {damagingEntity: p, hitEntity: {}});
  change(p, sword(10), sword(11));
  expect(events().filter(([trigger]) => trigger === "item_durability_changed")).toEqual([
    ["item_durability_changed", "minecraft:bow", {durability: 383, delta: -1}],
    ["item_durability_changed", "minecraft:fishing_rod", {durability: 62, delta: -2}],
    ["item_durability_changed", "minecraft:iron_sword", {durability: 239, delta: -1}],
  ]);
});

it("reads a tool broken by the action as the wear of its last point", () => {
  const p = player();
  fire("after.entityHitEntity", {damagingEntity: p, hitEntity: {}});
  change(p, stack("wooden_sword", 1, {damage: 58, maxDurability: 59}), undefined);
  // A stack that is taken away with more durability left did not break.
  fire("after.playerBreakBlock", {player: p});
  change(p, stack("iron_pickaxe", 1, {damage: 0, maxDurability: 250}), undefined);
  expect(events().filter(([trigger]) => trigger === "item_durability_changed")).toEqual([
    ["item_durability_changed", "minecraft:wooden_sword", {durability: 0, delta: -1}],
  ]);
});

it("ignores a worn tool without an action in the tick, in another slot or replaced by another item", () => {
  const p = player(), pick = (damage: number) => stack("iron_pickaxe", 1, {damage, maxDurability: 250});
  // A command replaced the tool.
  change(p, pick(0), pick(5));
  fire("after.playerBreakBlock", {player: p});
  fake.tick++;
  change(p, pick(0), pick(1));
  fire("after.playerBreakBlock", {player: p});
  change(p, pick(0), pick(1), 3);
  change(p, pick(0), stack("iron_axe", 1, {damage: 1, maxDurability: 250}));
  // Repair is not wear.
  change(p, pick(5), pick(4));
  expect(events().filter(([trigger]) => trigger === "item_durability_changed")).toEqual([]);
  expect(halt).not.toHaveBeenCalled();
});
