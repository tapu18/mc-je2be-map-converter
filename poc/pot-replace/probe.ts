// 中身入りの飾り壺を置き換えたとき、BE が中身を落とすか（#1167）。`scriptevent probe:pots go` を受けて POT_REPLACE を1行ずつ出す。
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
