// SimulatedPlayer.useItemInSlot が使用の直後に拒否される条件を測る（#1287）。
import { GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

let serial = 0;
const busy = (ms: number) => { for (const end = Date.now() + ms; Date.now() < end;); };

/**
 * hold tick 使って止め、gap tick 後から受け付けられるまで毎 tick 試す。経過は 1 回目の使用から数える。
 * late は 1 回目の使用を tick の中で遅らせる時間、stall は止めた tick に作る遅れ（ms）。tick 数と実時間を食い違わせる。
 */
async function trial(group: string, item: string, hold: number, gap: number, late = 0, stall = 0) {
  const i = serial++;
  const dim = world.getDimension("overworld");
  const p = spawnSimulatedPlayer({ dimension: dim, x: 2.5 + (i % 12), y: 80, z: 2.5 + (Math.floor(i / 12) % 12) }, `Use${i}`, GameMode.Survival);
  p.addEffect("hunger", 60, { amplifier: 255, showParticles: false });
  await system.waitTicks(45);
  p.getComponent("minecraft:inventory")!.container.setItem(0, new ItemStack(item, 8));
  await system.waitTicks(2);
  busy(late);
  const tick = system.currentTick, ms = Date.now();
  const first = p.useItemInSlot(0);
  if (hold) await system.waitTicks(hold);
  p.stopUsingItem();
  busy(stall);
  if (gap) await system.waitTicks(gap);
  const attempts: [ticks: number, ms: number, accepted: boolean][] = [];
  for (let n = 0; n < 40; n++) {
    const accepted = p.useItemInSlot(0);
    attempts.push([system.currentTick - tick, Date.now() - ms, accepted]);
    if (accepted) break;
    await system.waitTicks(1);
  }
  console.warn("USE_PROBE " + JSON.stringify({ group, item, hold, gap, late, stall, first, attempts }));
  p.disconnect();
}

system.afterEvents.scriptEventReceive.subscribe(async ({ id }) => {
  if (id !== "probe:use") return;
  try {
    world.getDimension("overworld").runCommand("fill 0 79 0 15 79 15 stone");
    const all: Promise<void>[] = [];
    for (const item of ["minecraft:apple", "minecraft:stick"])
      for (const hold of [0, 3, 6, 12]) all.push(trial("poll", item, hold, 0));
    for (const gap of [1, 2, 3, 4, 5, 6]) all.push(trial("gap", "minecraft:apple", 6, gap));
    await Promise.all(all);
    // 遅れはほかの試行にも効くので、1 件ずつ流す
    for (const late of [15, 30, 40]) for (let r = 0; r < 2; r++) await trial("late", "minecraft:apple", 6, 4, late);
    for (const gap of [1, 3]) for (let r = 0; r < 2; r++) await trial("stall", "minecraft:apple", 6, gap, 0, 300);
    // 毎 tick の負荷（ms）。50 を超えると、サーバーは tick に追いつけない
    for (const load of [30, 60, 120]) {
      const id = system.runInterval(() => busy(load), 1);
      await Promise.all([0, 1, 2, 3].map(() => trial(`load${load}`, "minecraft:apple", 6, 0)));
      system.clearRun(id);
      await system.waitTicks(20);
    }
    console.warn("USE_PROBE_DONE");
  } catch (e) { console.warn("USE_PROBE_DONE " + e); }
});
