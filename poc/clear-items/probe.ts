// `scriptevent probe:clear` を受けて、対応表の ID ごとに BE の clear を試す（#974）。
import { GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

declare const CLEAR_ITEMS: Item[];
export interface Item { id: string; data: number }
/** `syntax`: clear cannot name the ID. `kept`: it can, but the item stays. `stack`: Script API cannot make the item. */
export interface Row { id: string; data: number; outcome: "syntax" | "kept" | "stack" }

const attempt = <T>(run: () => T): T | string => { try { return run(); } catch (error) { return String(error); } };

async function probe() {
  const dimension = world.getDimension("overworld");
  const player = spawnSimulatedPlayer({x: 8.5, y: -60, z: 8.5, dimension}, "Clearer", GameMode.Survival);
  await system.waitTicks(10);
  const inventory = player.getComponent("minecraft:inventory")!.container!;
  let cleared = 0;
  for (const [index, {id, data}] of CLEAR_ITEMS.entries()) {
    if (index % 25 === 0) await system.waitTicks(1);
    const report = (outcome: Row["outcome"]) => console.log("CLEAR_ROW " + JSON.stringify({id, data, outcome} satisfies Row));
    inventory.clearAll();
    const stack = attempt(() => new ItemStack(id));
    if (typeof stack !== "string") inventory.setItem(0, stack);
    const result = attempt(() => dimension.runCommand(`clear Clearer ${id} ${data} -1`).successCount);
    if (typeof result === "string" && result.includes("Syntax error")) report("syntax");
    else if (typeof stack === "string") report("stack");
    else if (inventory.getItem(0)) report("kept");
    else cleared++;
  }
  console.log("CLEAR_DONE " + JSON.stringify({cleared}));
}

system.afterEvents.scriptEventReceive.subscribe(({id}) => {
  if (id === "probe:clear") probe().catch(error => console.error("CLEAR_FAILED " + error));
});
