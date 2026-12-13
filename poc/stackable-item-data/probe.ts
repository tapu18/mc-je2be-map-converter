// スタック可能アイテムにデータを持たせる候補の比較（#966）。`scriptevent probe:item <op>` を受けて ITEM_DATA を出す。
import { GameMode, ItemStack, system, world, type Container, type Entity } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

/** Serialized component data of the size and characters that maps use. */
const data = (key: string) => JSON.stringify({schemaVersion: 1, value: {["minecraft:custom_data"]: `${key} "引用" \\ %s %1$s 日本語 😀`}});
/** Text that stays out of the visible message: Bedrock does not print the arguments of a key without placeholders. */
const hidden = (key: string) => ({translate: "§r", with: [data(key)]});

type Carrier = "argument" | "appended" | "codes" | "name" | "property" | "adventure" | "none";
const write: Record<Exclude<Carrier, "property" | "none">, (stack: ItemStack, key: "a" | "b") => void> = {
  argument: (stack, key) => stack.setLore([hidden(key)]),
  appended: (stack, key) => stack.setLore(["first", {rawtext: [{text: "last"}, hidden(key)]}]),
  codes: (stack, key) => stack.setLore([key === "a" ? "§1§2§r" : "§1§3§r"]),
  name: (stack, key) => { stack.nameTag = "Key" + (key === "a" ? "§1§2§r" : "§1§3§r"); },
  adventure: (stack, key) => {
    stack.setCanDestroy([key === "a" ? "minecraft:dirt" : "minecraft:glass"]);
    stack.setCanPlaceOn([key === "a" ? "minecraft:glass" : "minecraft:dirt"]);
  },
};
const carriers = Object.keys(write) as (keyof typeof write)[];
const stackables = ["stick", "paper", "apple", "beetroot", "ender_eye", "carved_pumpkin", "honey_bottle", "trial_key", "amethyst_block"];

/** Everything a carrier writes, so that two stacks with the same print hold the same data. */
const print = (stack: ItemStack) => JSON.stringify([stack.nameTag ?? null, stack.getRawLore().map(line => line.rawtext
  ? line.rawtext.map(part => part.text ?? part.with) : line.text ?? line.with), stack.getCanDestroy(), stack.getCanPlaceOn(), stack.getDynamicProperty("data") ?? null]);
const attempt = (run: () => unknown): string => { try { run(); return "ok"; } catch (error) { return String(error); } };

const dimension = () => world.getDimension("overworld");
const container = (x: number, y: number, z: number): Container => dimension().getBlock({x, y, z})!.getComponent("minecraft:inventory")!.container!;
const contents = (inventory: Container) => Array.from({length: inventory.size}, (_, slot) => inventory.getItem(slot)).filter(stack => stack !== undefined);
const make = (carrier: Carrier, key: "a" | "b", amount: number, type = "minecraft:stick") => {
  const stack = carrier === "property" ? sources[key].clone() : new ItemStack(type, amount);
  stack.amount = amount;
  if (carrier !== "property" && carrier !== "none") write[carrier](stack, key);
  return stack;
};
let sources: Record<"a" | "b", ItemStack>;
async function until<T>(value: () => T | undefined | false, ticks = 400): Promise<T> {
  for (let tick = 0; tick < ticks; tick++) {
    const result = value();
    if (result) return result;
    await system.waitTicks(1);
  }
  throw Error("timed out: " + value);
}
const block = (command: string) => { if (!dimension().runCommand(command).successCount) throw Error("failed: " + command); };
/** Amounts per data, with the number of stacks. The label tells which data it is. */
function tally(stacks: readonly ItemStack[], carrier: Carrier) {
  const labels = new Map([[print(make(carrier, "a", 1)), "a"], [print(make(carrier, "b", 1)), "b"], [print(make("none", "a", 1)), "plain"]]);
  const result: Record<string, number[]> = {};
  for (const stack of stacks) (result[labels.get(print(stack)) ?? "LOST"] ??= []).push(stack.amount);
  return result;
}
const loaded = [...carriers, "property"] as Carrier[];
const droppedAt = (index: number) => ({x: 2.5 + index * 4, y: -59, z: 30.5});
const items = (tag: string) => dimension().getEntities({type: "minecraft:item", tags: [tag]});
const stackOf = (entity: Entity) => entity.getComponent("minecraft:item")!.itemStack;

const operations = {
  async setup() {
    // The structure holds the stacks whose dynamic properties were written as NBT.
    block("structure load je2be:property 0 -50 0");
    await until(() => dimension().getBlock({x: 0, y: -50, z: 0})?.getComponent("minecraft:inventory")?.container?.getItem(2));
    const injected = container(0, -50, 0);
    sources = {a: injected.getItem(0)!, b: injected.getItem(1)!};
    const wrong = injected.getItem(2)!;
    return {
      read: [sources.a.getDynamicProperty("data"), sources.b.getDynamicProperty("data")], headerUuid: wrong.getDynamicProperty("data") ?? null,
      stackable: sources.a.isStackable, amount: sources.a.amount,
      set: attempt(() => sources.a.clone().setDynamicProperty("data", "new")),
      remove: (() => { const copy = sources.a.clone(); copy.setDynamicProperty("data", undefined); return copy.isStackableWith(new ItemStack("stick")); })(),
    };
  },
  /** Writing and stacking per item type, without moving anything. */
  async types() {
    return Object.fromEntries(stackables.map(type => {
      const id = "minecraft:" + type;
      return [type, {
        property: attempt(() => new ItemStack(id).setDynamicProperty("data", "x")),
        ...Object.fromEntries(carriers.map(carrier => {
          const [a, same, b] = [make(carrier, "a", 1, id), make(carrier, "a", 1, id), make(carrier, "b", 1, id)];
          return [carrier, [a.isStackable, a.isStackableWith(same), a.isStackableWith(b), a.isStackableWith(new ItemStack(id))]];
        })),
      }];
    }));
  },
  async limits() {
    const longest = (high: number, set: (length: number) => void) => {
      let low = 0;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (attempt(() => set(middle)) === "ok") low = middle;
        else high = middle - 1;
      }
      return low;
    };
    const stack = new ItemStack("stick");
    const argument = (char: string) => longest(2000, length => stack.setLore([{translate: "§r", with: [char.repeat(length)]}]));
    const lines = (count: number) => attempt(() => new ItemStack("stick").setLore(Array.from({length: count}, () => "x")));
    const error = (run: () => void) => attempt(run).replace(/^.*?: /, "");
    return {
      plainLine: longest(2000, length => stack.setLore(["x".repeat(length)])), argument: {ascii: argument("x"), quote: argument('"'), kana: argument("あ")},
      lineError: error(() => stack.setLore(["x".repeat(1001)])), lines: {20: lines(20), 21: lines(21), 100: lines(100), 101: lines(101), 1000: lines(1000)},
      name: {ascii: longest(400, length => { stack.nameTag = "x".repeat(length); }), kana: longest(400, length => { stack.nameTag = "あ".repeat(length); }), code: longest(400, length => { stack.nameTag = "§1".repeat(length); })},
      // getLore returns the JSON text of a raw line, so a copy through getLore makes the data visible.
      copied: (() => { const source = make("argument", "a", 1), copy = new ItemStack("stick"); copy.setLore(source.getLore()); return {raw: print(copy) === print(source), lore: source.getLore()[0]!.startsWith('{"rawtext"')}; })(),
      adventureError: attempt(() => new ItemStack("stone").setCanPlaceOn(["minecraft:no_such_block"])) !== "ok",
    };
  },
  async hopper() {
    return Object.fromEntries(await Promise.all(loaded.map(async (carrier, index) => {
      const x = 2 + index * 4;
      block(`setblock ${x} -59 10 chest`);
      block(`setblock ${x} -58 10 hopper ["facing_direction"=0]`);
      block(`setblock ${x} -57 10 chest`);
      await system.waitTicks(1);
      const from = container(x, -57, 10), to = container(x, -59, 10);
      for (const [slot, stack] of [make(carrier, "a", 2), make(carrier, "b", 2), make("none", "a", 1), make(carrier, "a", 3)].entries()) from.setItem(slot, stack);
      await until(() => contents(to).reduce((sum, stack) => sum + stack.amount, 0) === 8);
      return [carrier, tally(contents(to), carrier)];
    })));
  },
  async dropped() {
    const result: Record<string, unknown> = {};
    for (const [index, carrier] of loaded.entries()) {
      const at = droppedAt(index), drop = (stack: ItemStack) => {
        const item = dimension().spawnItem(stack, at);
        item.clearVelocity();
        item.addTag("drop_" + carrier);
      };
      drop(make(carrier, "a", 2)); drop(make(carrier, "a", 3)); drop(make(carrier, "b", 2)); drop(make("none", "a", 1));
      // Equal item entities merge on the ground.
      await until(() => dimension().getEntities({type: "minecraft:item", location: at, maxDistance: 3}).length === 3);
      result[carrier] = tally(dimension().getEntities({type: "minecraft:item", location: at, maxDistance: 3}).map(stackOf), carrier);
    }
    return result;
  },
  /** The player's inventory, its own drop, picking that up again, and a broken container. */
  async player() {
    const player = spawnSimulatedPlayer({x: 40.5, y: -60, z: 40.5, dimension: dimension()}, "Carrier", GameMode.Survival);
    await until(() => player.isValid);
    await system.waitTicks(5);
    const inventory = player.getComponent("minecraft:inventory")!.container!;
    const near = () => dimension().getEntities({type: "minecraft:item", location: player.location, maxDistance: 10});
    const result: Record<string, unknown> = {};
    for (const carrier of loaded) {
      inventory.clearAll();
      inventory.addItem(make(carrier, "a", 2)); inventory.addItem(make(carrier, "a", 3)); inventory.addItem(make(carrier, "b", 2));
      const added = tally(contents(inventory), carrier);
      player.selectedSlotIndex = 0;
      player.dropSelectedItem();
      const entity = await until(() => near()[0]);
      const thrown = tally(near().map(stackOf), carrier);
      player.teleport(entity.location);
      await until(() => { if (near()[0]) player.teleport(near()[0]!.location); return near().length === 0; });
      const picked = tally(contents(inventory), carrier);
      player.teleport({x: 40.5, y: -60, z: 40.5});
      block("setblock 44 -60 44 chest");
      await system.waitTicks(1);
      container(44, -60, 44).addItem(make(carrier, "a", 4));
      block("setblock 44 -60 44 air destroy");
      const fallen = () => dimension().getEntities({type: "minecraft:item", location: {x: 44.5, y: -60, z: 44.5}, maxDistance: 3}).filter(item => stackOf(item).typeId === "minecraft:stick");
      await until(() => fallen()[0]);
      const broken = tally(fallen().map(stackOf), carrier);
      for (const item of dimension().getEntities({type: "minecraft:item", location: {x: 44.5, y: -60, z: 44.5}, maxDistance: 5})) item.remove();
      result[carrier] = {added, thrown, picked, broken};
    }
    player.remove();
    return result;
  },
  async custom() {
    const item = new ItemStack("probe:apple"), vanilla = new ItemStack("apple");
    const set = attempt(() => item.setDynamicProperty("data", "x"));
    const stand = dimension().spawnEntity("minecraft:armor_stand", {x: 20.5, y: -60, z: 50.5});
    stand.runCommand("replaceitem entity @s slot.weapon.mainhand 0 probe:apple");
    const has = (id: string) => stand.runCommand(`testfor @s[hasitem={item=${id},location=slot.weapon.mainhand}]`).successCount;
    const result = {
      set, stackable: item.isStackable, max: item.maxAmount, hasVanilla: has("apple"), hasCustom: has("probe:apple"),
      food: [vanilla, item].map(stack => stack.hasComponent("minecraft:food")), tags: [vanilla, item].map(stack => stack.getTags()),
      names: [vanilla, item].map(stack => stack.localizationKey),
    };
    stand.remove();
    return result;
  },
  /** Containers and item entities saved by the previous process. */
  async saved() {
    await until(() => dimension().getBlock({x: 0, y: -50, z: 0}));
    const injected = container(0, -50, 0);
    sources = {a: injected.getItem(0)!, b: injected.getItem(1)!};
    await until(() => loaded.every(carrier => items("drop_" + carrier).length));
    return Object.fromEntries(loaded.map((carrier, index) => [carrier, {
      chest: tally(contents(container(2 + index * 4, -59, 10)), carrier),
      ground: tally(dimension().getEntities({type: "minecraft:item", location: droppedAt(index), maxDistance: 3}).map(stackOf), carrier),
    }]));
  },
};
export type Operation = keyof typeof operations;

system.afterEvents.scriptEventReceive.subscribe(({id, message}) => {
  if (id !== "probe:item") return;
  const op = message as Operation;
  operations[op]().then(result => console.log("ITEM_DATA " + JSON.stringify({op, result})), error => console.log("ITEM_DATA " + JSON.stringify({op, error: String(error)})));
});
