// 動いているピストンについて、毎 tick のスクリプトと pistonActivate に見える値を出す（#1420）。`scriptevent probe:probe go` で始める。
import { BlockPermutation, system, world, type Block } from "@minecraft/server";
import { bedrockFacing, cases, TICKS, type Vec } from "./cases.ts";

const dimension = () => world.getDimension("overworld");
const at = ([x, y, z]: Vec): Block => dimension().getBlock({x, y, z})!;
const short = (id: string) => id.replace("minecraft:", "");
const print = (row: unknown) => console.log(`PISTON ${JSON.stringify(row)}`);
const attempt = <T>(run: () => T): T | string => { try { return run(); } catch (error) { return String(error); } };
const piston = (block: Block) => attempt(() => {
  const part = block.getComponent("minecraft:piston")!;
  return {state: part.state, moving: part.isMoving, attached: attempt(() => part.getAttachedBlocksLocations().map(({x, y, z}) => [x, y, z]))};
});
const cells = (item: typeof cases[number]) => Object.fromEntries(item.cells.map(cell => [cell.name, short(at(cell.at).typeId)]));

let start: number | undefined;
world.afterEvents.pistonActivate.subscribe(({block, isExpanding}) => {
  if (start === undefined) return;
  const {x, y, z} = block.location, item = cases.find(({base}) => base[0] === x && base[1] === y && base[2] === z);
  if (item) print({kind: "event", tick: system.currentTick - start, name: item.name, isExpanding, piston: piston(block), cells: cells(item)});
});
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "probe:probe") return;
  for (const item of cases) {
    at(item.base).setPermutation(BlockPermutation.resolve(item.sticky ? "minecraft:sticky_piston" : "minecraft:piston", {facing_direction: bedrockFacing[item.facing]!}));
    for (const block of item.blocks) at(block.at).setType("minecraft:" + (block.id === "slime_block" ? "slime" : block.id));
  }
  await system.waitTicks(10);
  const interval = system.runInterval(() => {
    start ??= system.currentTick;
    const tick = system.currentTick - start;
    if (tick >= TICKS) { system.clearRun(interval); print({kind: "end"}); return; }
    for (const item of cases) print({kind: "tick", tick, name: item.name, piston: piston(at(item.base)), cells: cells(item)});
    for (const item of cases) {
      if (tick === item.on) at(item.power).setType("minecraft:redstone_block");
      if (tick === item.off) at(item.power).setType("minecraft:air");
    }
  }, 1);
});
