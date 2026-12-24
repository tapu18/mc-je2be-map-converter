// `scriptevent probe:light` を受けて、BE の light_block 系の ID を give・clear・hasitem・設置で試す（#1357）。
import { Direction, GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const attempt = <T>(run: () => T): T | string => { try { return run(); } catch (error) { return String(error); } };
const bare = "minecraft:light_block", bright = "minecraft:light_block_15";

async function probe() {
  const dimension = world.getDimension("overworld");
  const player = spawnSimulatedPlayer({x: 8.5, y: -60, z: 8.5, dimension}, "Taker", GameMode.Survival);
  await system.waitTicks(10);
  // Closed off from the sky, so that only the placed block gives light.
  dimension.runCommand("fill 5 -61 5 12 -56 11 stone hollow");
  await system.waitTicks(20);
  const inventory = player.getComponent("minecraft:inventory")!.container!;
  const held = () => { const item = inventory.getItem(0); return item ? {id: item.typeId, amount: item.amount, max: item.maxAmount} : null; };
  const command = (text: string) => attempt(() => dimension.runCommand(text).successCount);
  const place = async () => {
    const at = {x: 10, y: -60, z: 8};
    dimension.getBlock(at)!.setType("minecraft:air");
    player.selectedSlotIndex = 0;
    await system.waitTicks(5);
    const dark = attempt(() => dimension.getBlock(at)!.getLightLevel());
    const used = attempt(() => player.useItemInSlotOnBlock(0, {...at, y: -61}, Direction.Up, {x: 0.5, y: 1, z: 0.5}));
    await system.waitTicks(5);
    const block = dimension.getBlock(at)!;
    return {used, block: block.typeId, dark, light: attempt(() => block.getLightLevel()), left: held()};
  };
  const stacks: Record<string, () => unknown> = {};
  for (const [id, data] of [[bare, 0], [bare, 15], [bright, 0], ["minecraft:light_block_0", 0]] as const) stacks[`give ${id} 2 ${data}`] = () => command(`give Taker ${id} 2 ${data}`);
  for (const id of [bare, bright]) stacks[`new ItemStack(${id})`] = () => attempt(() => { inventory.setItem(0, new ItemStack(id, 2)); return 1; });
  const rows: Record<string, unknown> = {};
  for (const [name, make] of Object.entries(stacks)) {
    const clears: Record<string, unknown> = {};
    for (const id of [bare, bright]) for (const data of [-1, 0]) {
      inventory.clearAll(); make();
      const result = command(`clear Taker ${id} ${data} -1`);
      clears[`${id} ${data}`] = {result, left: held()};
    }
    inventory.clearAll();
    const made = make(), item = held();
    const hasitem = Object.fromEntries([bare, bright].map(id => [id, command(`testfor @a[name=Taker,hasitem={item=${id}}]`)]));
    rows[name] = {made, held: item, clears, hasitem, placed: await place()};
    await system.waitTicks(5);
  }
  console.log("LIGHT_DONE " + JSON.stringify(rows));
}

system.afterEvents.scriptEventReceive.subscribe(({id}) => {
  if (id === "probe:light") probe().catch(error => console.error("LIGHT_FAILED " + error));
});
