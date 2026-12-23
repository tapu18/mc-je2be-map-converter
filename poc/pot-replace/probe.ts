// 中身入りの飾り壺を置き換えたとき、BE が中身を落とすか（#1167）。`scriptevent probe:pots go` を受けて POT_REPLACE を1行ずつ出す。
// #1217: `scriptevent probe:paths go` は、コマンドブロックからの置き換えと、読み込まれていないチャンクへの構造物の配置を測り、POT_PATHS を出す。
import { BlockPermutation, BlockVolume, system, world, type Entity } from "@minecraft/server";

const dimension = () => world.getDimension("overworld");
const run = (command: string): number | string => { try { return dimension().runCommand(command).successCount; } catch (error) { return String(error); } };
const [x, y, z] = [8, 80, 8], at = `${x} ${y} ${z}`;
const block = () => dimension().getBlock({x, y, z})!;
const items = (): Entity[] => dimension().getEntities({type: "minecraft:item"});
const print = (entity: Entity) => {
  const {itemStack} = entity.getComponent("minecraft:item")!, {location: p} = entity;
  return `${itemStack.typeId.replace("minecraft:", "")} ${itemStack.amount} @${[p.x - x, p.y - y, p.z - z].map(n => Math.floor(n)).join(",")}`;
};
const pot = (at: string) => run(`structure load je2be:pot ${at}`);
const place = (id: string) => world.structureManager.place(`je2be:${id}`, dimension(), {x, y, z});

/** Every case starts with a pot of two apples at the position. */
const cases: Record<string, () => unknown> = {
  "setblock air": () => run(`setblock ${at} air`),
  "setblock stone": () => run(`setblock ${at} stone`),
  "setblock air replace": () => run(`setblock ${at} air replace`),
  "setblock same pot": () => run(`setblock ${at} decorated_pot`),
  "setblock turned pot": () => run(`setblock ${at} decorated_pot ["direction"=2]`),
  "setblock destroy": () => run(`setblock ${at} air destroy`),
  "setblock keep": () => run(`setblock ${at} stone keep`),
  "fill air": () => run(`fill 7 79 7 9 81 9 air`),
  "fill stone": () => run(`fill 7 79 7 9 81 9 stone`),
  "fill hollow": () => run(`fill 7 79 7 9 81 9 stone hollow`),
  "fill filter": () => run(`fill 7 79 7 9 81 9 air replace decorated_pot`),
  "fill destroy": () => run(`fill 7 79 7 9 81 9 air destroy`),
  "clone air": () => run(`clone 20 90 8 20 90 8 ${at}`),
  "clone stone": () => { run("setblock 20 80 8 stone"); return run(`clone 20 80 8 20 80 8 ${at}`); },
  "clone pot": () => { pot("20 80 8"); return run(`clone 20 80 8 20 80 8 ${at}`); },
  "clone empty pot": () => { run("setblock 20 80 8 decorated_pot"); return run(`clone 20 80 8 20 80 8 ${at}`); },
  "clone move source": () => run(`clone ${at} ${at} 20 80 8 replace move`),
  "structure air": () => run(`structure load je2be:air ${at}`),
  "structure stone": () => run(`structure load je2be:stone ${at}`),
  "structure pot": () => pot(at),
  "place stone": () => place("stone"),
  "place air": () => place("air"),
  "setType air": () => block().setType("minecraft:air"),
  "setPermutation turned": () => block().setPermutation(BlockPermutation.resolve("minecraft:decorated_pot", {direction: 2})),
  "setPermutation stone": () => block().setPermutation(BlockPermutation.resolve("minecraft:stone")),
  "fillBlocks air": () => dimension().fillBlocks(new BlockVolume({x, y, z}, {x, y, z}), "minecraft:air").getCapacity(),
  // What a neighbor drops, and when.
  "torch on pot": () => { run(`setblock 8 81 8 torch ["torch_facing_direction"="top"]`); return run(`setblock ${at} air`); },
  "torch on stone": () => { run(`setblock ${at} stone`); for (const item of items()) item.remove(); run(`setblock 8 81 8 torch ["torch_facing_direction"="top"]`); return run(`setblock ${at} air`); },
};

system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "probe:pots") return;
  for (const tileDrops of [true, false]) {
    world.gameRules.doTileDrops = tileDrops;
    for (const [name, act] of Object.entries(cases)) {
      run("fill 6 78 6 10 82 10 air"); run("setblock 20 80 8 air");
      await system.waitTicks(3);
      for (const item of items()) item.remove();
      pot(at);
      await system.waitTicks(2);
      let result: unknown;
      try { result = act() ?? null; } catch (error) { result = String(error); }
      const now = items().map(print).sort();
      await system.waitTicks(5);
      // Items roll away, so only what lies there is stable.
      const later = items().map(item => print(item).replace(/ @.*/, "")).sort(), after = block().typeId.replace("minecraft:", "");
      for (const item of items()) item.remove();
      // What the pot at the position still holds.
      run(`setblock ${at} air destroy`);
      const held = items().map(print).sort();
      console.log(`POT_REPLACE ${JSON.stringify({name, tileDrops, result, now, later, after, held: after === "decorated_pot" ? held : null})}`);
    }
  }
  console.log(`POT_REPLACE ${JSON.stringify({name: "end"})}`);
});

/** Command blocks with these commands come from record.ts, as `je2be:cb_<index>`. They run as soon as they are placed. */
const commandBlocks = 9;
const report = (row: unknown) => console.log(`POT_PATHS ${JSON.stringify(row)}`);

async function commandBlockCase(index: number) {
  run("fill 6 78 6 10 82 10 air");
  await system.waitTicks(3);
  for (const item of items()) item.remove();
  if (index !== 0) pot(at);
  await system.waitTicks(2);
  run(`structure load je2be:cb_${index} 12 80 8`);
  const start = system.currentTick;
  let first: {tick: number; items: string[]} | undefined;
  for (let i = 0; i < 20; i++) {
    const now = items().map(print).sort();
    if (now.length && !first) first = {tick: system.currentTick - start, items: now};
    await system.waitTicks(1);
  }
  const after = block().typeId.replace("minecraft:", "");
  for (const item of items()) item.remove();
  run("setblock 12 80 8 air");
  run(`setblock ${at} air destroy`);
  const held = items().map(print).sort();
  for (const item of items()) item.remove();
  report({path: "command block", index, first: first ?? null, after, held: after === "decorated_pot" ? held : null});
}

const until = async (done: () => boolean, ticks: number) => {
  for (let i = 0; i < ticks; i++) { if (done()) return i; await system.waitTicks(1); }
  return done() ? ticks : null;
};
/** A pot in its own far chunk, which only a ticking area loads. */
async function unloadedCase(name: string, index: number) {
  const far = {x: 1016 + index * 160, y: 80, z: 1016}, spot = `${far.x} ${far.y} ${far.z}`, area = `far${index}`;
  const there = () => { try { return dimension().getBlock(far); } catch { return undefined; } };
  const drops = () => items().filter(({location: l}) => Math.abs(l.x - far.x) < 8 && Math.abs(l.z - far.z) < 8);
  const show = () => drops().map(entity => {
    const {itemStack} = entity.getComponent("minecraft:item")!, {location: l} = entity;
    return `${itemStack.typeId.replace("minecraft:", "")} ${itemStack.amount} @${[l.x - far.x, l.y - far.y, l.z - far.z].map(Math.floor).join(",")}`;
  }).sort();
  const load = () => run(`tickingarea add ${far.x} 0 ${far.z} ${far.x} 0 ${far.z} ${area}`);
  load();
  if (await until(() => !!there(), 400) === null) return report({path: "unloaded", name, error: "never loaded"});
  run(`fill ${far.x - 1} 79 ${far.z - 1} ${far.x + 1} 79 ${far.z + 1} stone`);
  const placed = pot(spot);
  await system.waitTicks(5);
  run(`tickingarea remove ${area}`);
  if (await until(() => !there(), 600) === null) return report({path: "unloaded", name, error: "never unloaded"});
  await system.waitTicks(20);
  const result = name === "none" ? null : run(`structure load je2be:${name} ${spot}`);
  const now = {loaded: !!there(), items: show()};
  await system.waitTicks(20);
  const waited = {loaded: !!there(), items: show()};
  load();
  await until(() => !!there(), 400);
  // From the first tick that the block can be read.
  const seen: {tick: number; block: string | undefined; items: string[]}[] = [], start = system.currentTick;
  for (let i = 0; i < 60; i++) {
    const row = {tick: system.currentTick - start, block: there()?.typeId.replace("minecraft:", ""), items: show()}, last = seen.at(-1);
    // Where an item rolls afterwards is not stable.
    if (!last || last.block !== row.block || last.items.length !== row.items.length) seen.push(row);
    await system.waitTicks(1);
  }
  for (const item of drops()) item.remove();
  const after = there()?.typeId;
  run(`setblock ${spot} air destroy`);
  const held = show();
  for (const item of drops()) item.remove();
  run(`tickingarea remove ${area}`);
  report({path: "unloaded", name, placed, result, now, waited, seen, held: after === "minecraft:decorated_pot" ? held : null});
}

system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "probe:paths") return;
  try {
    for (let index = 0; index < commandBlocks; index++) await commandBlockCase(index);
    // Separate places, so they can wait for their chunks together.
    await Promise.all(["none", "air", "stone", "chest", "pot"].map(unloadedCase));
  } catch (error) { report({error: String(error)}); }
  report({path: "end"});
});
