// 飾り壺の中身・容器の鍵・ルートテーブルを安定版 API で扱えるか（#1006）。`scriptevent probe:block <op>` を受けて BLOCK_NBT を出す。
import { Direction, GameMode, ItemStack, system, world, type Block, type Container, type Entity } from "@minecraft/server";
import { spawnSimulatedPlayer, type SimulatedPlayer } from "@minecraft/server-gametest";

const dimension = () => world.getDimension("overworld");
const block = (x: number, y: number, z: number): Block => dimension().getBlock({x, y, z})!;
const container = (x: number, y: number, z: number): Container | undefined => block(x, y, z).getComponent("minecraft:inventory")?.container;
/** The success count, or the error, of a command. */
const run = (command: string): number | string => { try { return dimension().runCommand(command).successCount; } catch (error) { return String(error); } };
const attempt = <T>(get: () => T): T | string => { try { return get(); } catch (error) { return String(error); } };
const contents = (inventory: Container | undefined) => inventory && Array.from({length: inventory.size}, (_, slot) => inventory.getItem(slot)).filter(stack => stack !== undefined);
const print = (stack: ItemStack | undefined) => stack ? [stack.typeId, stack.amount, stack.nameTag ?? null, stack.getLore(), stack.getDynamicProperty("data") ?? null] : null;
const ids = (stacks: readonly ItemStack[] | undefined) => stacks?.map(stack => `${stack.typeId} ${stack.amount}`).sort();
const stackOf = (entity: Entity) => entity.getComponent("minecraft:item")!.itemStack;
const clear = () => { for (const item of dimension().getEntities({type: "minecraft:item"})) item.remove(); };
const drops = (x: number, y: number, z: number) => dimension().getEntities({type: "minecraft:item", location: {x: x + 0.5, y, z: z + 0.5}, maxDistance: 3}).map(stackOf);

const tablet = (amount = 1) => { const stack = new ItemStack("minecraft:stick", amount); stack.nameTag = "Tablet"; stack.setLore(["L"]); return stack; };
/** Not stackable, so that it can hold a dynamic property. */
const marked = () => { const stack = new ItemStack("minecraft:iron_sword"); stack.nameTag = "Blade"; stack.setDynamicProperty("data", "x"); return stack; };

const events: unknown[] = [];
const locks = new Map<string, string>();
const key = ({x, y, z}: {x: number; y: number; z: number}) => `${x},${y},${z}`;
let cancelled = 0;
world.beforeEvents.playerInteractWithBlock.subscribe(event => {
  events.push(["before", event.block.typeId, print(event.itemStack), event.isFirstEvent]);
  const wanted = locks.get(key(event.block));
  if (wanted === undefined || event.itemStack?.typeId === wanted) return;
  event.cancel = true;
  cancelled++;
});
world.afterEvents.playerInteractWithBlock.subscribe(event => events.push(["after", event.block.typeId, print(event.beforeItemStack), print(event.itemStack)]));
world.afterEvents.blockContainerOpened.subscribe(event => events.push(["opened", event.block.typeId]));
const during = async (act: () => unknown) => {
  events.length = 0;
  const result = attempt(act);
  await system.waitTicks(5);
  return {result, events: [...events]};
};

const players: SimulatedPlayer[] = [];
/** A new player in front of the block, holding the stack. A player that opened a container keeps it open until it leaves. */
async function holding(at: Block, stack?: ItemStack): Promise<SimulatedPlayer> {
  for (const old of players.splice(0)) old.remove();
  await system.waitTicks(5);
  const who = spawnSimulatedPlayer({x: at.x + 0.5, y: -60, z: at.z - 1.5, dimension: dimension()}, "Potter", GameMode.Survival);
  players.push(who);
  await system.waitTicks(10);
  who.teleport({x: at.x + 0.5, y: -60, z: at.z - 1.5}, {facingLocation: {x: at.x + 0.5, y: at.y + 0.5, z: at.z + 0.5}});
  who.selectedSlotIndex = 0;
  who.getComponent("minecraft:inventory")!.container!.setItem(0, stack);
  await system.waitTicks(5);
  return who;
}
const held = (who: SimulatedPlayer) => print(who.getComponent("minecraft:inventory")!.container!.getItem(0));
/** Use the held item on the block, or touch the block with an empty hand. */
const use = (who: SimulatedPlayer, at: Block) => held(who)
  ? who.useItemInSlotOnBlock(0, at.location, Direction.North, {x: 0.5, y: 0.5, z: 0.5}) : who.interactWithBlock(at.location, Direction.North);
/** Read a pot without changing it: copy it, break the copy and take its drops, all in one tick. */
function copied(pot: Block, x: number, y: number, z: number) {
  const cloned = run(`clone ${pot.x} ${pot.y} ${pot.z} ${pot.x} ${pot.y} ${pot.z} ${x} ${y} ${z}`);
  const before = new Set(dimension().getEntities({type: "minecraft:item"}).map(entity => entity.id));
  const broken = run(`setblock ${x} ${y} ${z} air destroy`);
  const found = dimension().getEntities({type: "minecraft:item"}).filter(entity => !before.has(entity.id));
  const stacks = found.map(stackOf);
  for (const entity of found) entity.remove();
  return {cloned, broken, stacks: stacks.sort((a, b) => a.typeId < b.typeId ? -1 : 1).map(print)};
}

const operations = {
  async components() {
    const result: Record<string, unknown> = {};
    for (const id of ["decorated_pot", "chest", "barrel"]) {
      run(`setblock 4 -60 4 ${id}`);
      await system.waitTicks(1);
      result[id] = block(4, -60, 4).getComponents().map(component => component.typeId).sort();
    }
    run("setblock 4 -60 4 air");
    return result;
  },
  async potRead() {
    run("setblock 8 -60 12 decorated_pot");
    const pot = block(8, -60, 12), result: Record<string, unknown> = {};
    for (const [name, stack] of Object.entries({insert: tablet(), different: new ItemStack("minecraft:apple"), same: tablet(2), bareHand: undefined})) {
      const who = await holding(pot, stack);
      result[name] = {...await during(() => use(who, pot)), left: held(who), pot: copied(pot, 20, -50, 12).stacks};
    }
    result.inventory = pot.getComponent("minecraft:inventory") !== undefined;
    const item = attempt(() => pot.getItemStack(1, true));
    result.itemStack = typeof item === "string" ? item : print(item);
    result.loot = ids(world.getLootTableManager().generateLootFromBlock(pot));
    clear();
    result.copied = copied(pot, 20, -50, 12);
    result.copiedAgain = copied(pot, 20, -50, 12);
    result.left = dimension().getEntities({type: "minecraft:item"}).length;
    // Without the game rule the copy drops its contents but not the pot itself.
    world.gameRules.doTileDrops = false;
    result.copiedWithoutDrops = copied(pot, 20, -50, 12).stacks;
    world.gameRules.doTileDrops = true;
    result.copiedAfterToggle = copied(pot, 20, -50, 12).stacks;
    world.structureManager.delete("probe:pot");
    const saved = world.structureManager.createFromWorld("probe:pot", dimension(), pot.location, pot.location, {includeEntities: false});
    world.structureManager.place(saved, dimension(), {x: 22, y: -50, z: 12});
    result.structure = copied(block(22, -50, 12), 20, -50, 12);
    run("setblock 22 -50 12 air");
    run("setblock 8 -60 12 air");
    run("setblock 8 -60 12 decorated_pot");
    const who = await holding(pot, marked());
    await during(() => use(who, pot));
    result.marked = copied(pot, 20, -50, 12);
    clear();
    run("setblock 8 -61 12 hopper");
    await system.waitTicks(20);
    result.hopper = contents(container(8, -61, 12))?.map(print);
    result.afterHopper = copied(pot, 20, -50, 12);
    run("setblock 8 -61 12 grass_block");
    return result;
  },
  async potWrite() {
    const result: Record<string, unknown> = {};
    const read = (x: number) => copied(block(x, -60, 20), 20, -50, 20).stacks;
    for (const x of [4, 8, 12, 16]) run(`setblock ${x} -60 20 decorated_pot`);
    result.replaceitem = [run("replaceitem block 4 -60 20 slot.container 0 apple 2"), read(4)];
    result.lootReplace = [run('loot replace block 4 -60 20 slot.container 0 loot "probe/two"'), read(4)];
    result.lootInsert = [run('loot insert 4 -60 20 loot "probe/two"'), read(4)];
    run("setblock 8 -59 20 hopper");
    container(8, -59, 20)!.setItem(0, tablet(2));
    await system.waitTicks(20);
    result.hopper = read(8);
    result.structure = [run("structure load je2be:pot_item 12 -60 20"), read(12)];
    result.template = [run("clone 12 -60 20 12 -60 20 16 -60 20"), read(16)];
    result.clear = [run("setblock 12 -60 20 decorated_pot"), read(12)];
    result.clearByAir = [run("setblock 12 -60 20 air"), run("setblock 12 -60 20 decorated_pot"), read(12)];
    for (const x of [4, 8, 12, 16]) run(`setblock ${x} -60 20 air`);
    run("setblock 8 -59 20 air");
    clear();
    return result;
  },
  async lock() {
    const result: Record<string, unknown> = {};
    let x = 0;
    /** Every attempt gets its own container, so that an earlier one can not leave it open. */
    const open = async (type: "barrel" | "chest", stack?: ItemStack, key?: string, structure?: string) => {
      const at = block(x += 3, -60, 30);
      const loaded = structure ? run(`structure load je2be:${structure} ${x} -60 30`) : run(type === "barrel" ? `setblock ${x} -60 30 barrel ["facing_direction"=2]` : `setblock ${x} -60 30 chest`);
      if (key) locks.set(`${x},-60,30`, key);
      const who = await holding(at, stack);
      cancelled = 0;
      const {events} = await during(() => use(who, at));
      const log = events.map(event => (event as unknown[])[0]);
      return {loaded, log, cancelled, ...(type === "barrel" && {barrelOpen: at.permutation.getState("open_bit")})};
    };
    const stick = () => new ItemStack("minecraft:stick"), barrier = () => new ItemStack("minecraft:barrier");
    for (const type of ["barrel", "chest"] as const) result[type] = {
      unlocked: {empty: await open(type), stick: await open(type, stick())},
      locked: {empty: await open(type, undefined, "minecraft:barrier"), stick: await open(type, stick(), "minecraft:barrier"), key: await open(type, barrier(), "minecraft:barrier")},
    };
    result.native = {};
    for (const name of ["lock_string", "lock_compound"]) (result.native as Record<string, unknown>)[name] = await open("barrel", stick(), undefined, name);
    return result;
  },
  async lootTable() {
    const result: Record<string, unknown> = {};
    const load = async (name: string, x: number) => { const loaded = run(`structure load je2be:${name} ${x} -60 40`); await system.waitTicks(1); return loaded; };
    result.read = [await load("chest_table", 4), ids(contents(container(4, -60, 40))), ids(contents(container(4, -60, 40)))];
    await load("chest_table", 8);
    const who = await holding(block(8, -60, 40), new ItemStack("minecraft:stick"));
    const opened = await during(() => use(who, block(8, -60, 40)));
    result.opened = [opened.events.map(event => (event as unknown[])[0]), ids(contents(container(8, -60, 40)))];
    await load("chest_table", 40);
    container(40, -60, 40)!.setItem(5, new ItemStack("minecraft:apple"));
    result.written = ids(contents(container(40, -60, 40)));
    const later = await holding(block(40, -60, 40), new ItemStack("minecraft:stick"));
    await during(() => use(later, block(40, -60, 40)));
    // The table may land on the written slot, so only tell whether it was still applied.
    result.writtenThenOpened = contents(container(40, -60, 40))!.some(stack => stack.typeId !== "minecraft:apple");
    await load("chest_table", 12);
    run("setblock 12 -61 40 hopper");
    await system.waitTicks(40);
    result.hopper = ids(contents(container(12, -61, 40)));
    run("setblock 12 -61 40 grass_block");
    await load("chest_table", 16);
    clear();
    run("setblock 16 -60 40 air destroy");
    await system.waitTicks(1);
    result.broken = ids(drops(16, -60, 40));
    clear();
    result.missing = [await load("chest_missing", 20), ids(contents(container(20, -60, 40)))];
    run("setblock 24 -60 40 chest");
    result.insert = [run('loot insert 24 -60 40 loot "probe/two"'), ids(contents(container(24, -60, 40)))];
    const manager = world.getLootTableManager(), table = manager.getLootTable("probe/two");
    result.manager = [table?.path, table && ids(manager.generateLootFromTable(table))];
    result.managerMissing = manager.getLootTable("probe/missing") === undefined;
    result.potBroken = [await load("pot_table", 28), (clear(), run("setblock 28 -60 40 air destroy")), ids(drops(28, -60, 40))];
    clear();
    await load("pot_table", 32);
    result.potCopied = copied(block(32, -60, 40), 20, -50, 40).stacks;
    run("setblock 32 -61 40 hopper");
    await system.waitTicks(20);
    result.potHopper = ids(contents(container(32, -61, 40)));
    run("setblock 32 -61 40 grass_block");
    await load("pot_table", 36);
    const other = await holding(block(36, -60, 40), new ItemStack("minecraft:stone"));
    const inserted = await during(() => use(other, block(36, -60, 40)));
    result.potInsert = [inserted.events.map(event => (event as unknown[])[0]), held(other), copied(block(36, -60, 40), 20, -50, 40).stacks];
    return result;
  },
};
/** Not part of the recorded results: milliseconds for 200 reads of one pot. */
export async function readCost(): Promise<number> {
  run("setblock 8 -60 12 air");
  run("setblock 8 -60 12 decorated_pot");
  const start = Date.now();
  for (let i = 0; i < 200; i++) copied(block(8, -60, 12), 20, -50, 12);
  return Date.now() - start;
}
export type Operation = keyof typeof operations;

system.afterEvents.scriptEventReceive.subscribe(({id, message}) => {
  if (id !== "probe:block") return;
  const op = message as Operation;
  operations[op]().then(result => console.log("BLOCK_NBT " + JSON.stringify({op, result})), error => console.log("BLOCK_NBT " + JSON.stringify({op, error: String(error) + (error as Error).stack})));
});
