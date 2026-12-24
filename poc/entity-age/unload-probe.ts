// #1267: how often a property written in beforeEvents.entityRemove is lost when a chunk unloads, and what the item has instead.
import { ItemStack, system, world, type Entity } from "@minecraft/server";

const wait = (ticks: number) => new Promise<void>(resolve => system.runTimeout(resolve, ticks));
const until = async (test: () => boolean, limit: number) => { for (let i = 0; i < limit && !test(); i++) await wait(1); };
const out = (row: object) => console.log(`UNLOAD_ROW ${JSON.stringify(row)}`);
const written = new Map<string, number>();
world.beforeEvents.entityRemove.subscribe(({ removedEntity: item }) => {
  if (item.typeId !== "minecraft:item") return;
  item.setDynamicProperty("probe:remove", system.currentTick);
  if (item.getDynamicProperty("probe:remove") === system.currentTick) written.set(item.id, system.currentTick);
});

const tally: Record<string, number> = {};
const count = (key: string) => { tally[key] = (tally[key] ?? 0) + 1; };
/** Ticks from the last ordinary write to the end of the ticking area. The runtime saves every 200 ticks. */
const quiet = [5, 60, 199];
/** One item in each of the 100 chunks of an area leaves and returns. */
async function cycle(site: number, rounds: number, away: number) {
  const dim = world.getDimension("overworld"), from = 1008 + site * 320, name = `far${site}`;
  const spots = Array.from({ length: 100 }, (_, i) => ({ x: from + (i % 10) * 16 + 0.5, y: -59.5, z: 1008.5 + Math.floor(i / 10) * 16 }));
  const add = () => dim.runCommand(`tickingarea add ${from} 0 1008 ${from + 144} 0 1152 ${name}`);
  add();
  await until(() => spots.every(at => dim.isChunkLoaded(at)), 400);
  await wait(site * 7);
  for (let round = 0; round < rounds; round++) {
    const ids = spots.map(at => {
      const item: Entity = dim.spawnItem(new ItemStack("minecraft:apple"), at);
      item.clearVelocity();
      item.setDynamicProperty("probe:early", system.currentTick);
      return item.id;
    });
    await wait(20);
    const last = system.currentTick;
    for (const id of ids) world.getEntity(id)!.setDynamicProperty("probe:last", last);
    await wait(quiet[site % quiet.length]!);
    dim.runCommand(`tickingarea remove ${name}`);
    await until(() => ids.every(id => !world.getEntity(id)), 200);
    await wait(away);
    add();
    await until(() => ids.every(id => world.getEntity(id)?.isValid), 200);
    for (const [chunk, id] of ids.entries()) {
      const back = world.getEntity(id), removed = written.get(id);
      const kind = !back?.isValid ? "not back" : removed === undefined ? "no event" : back.getDynamicProperty("probe:remove") === removed ? "kept" : "lost";
      count(kind);
      if (kind === "lost") out({ kind, site, round, chunk, sinceLast: removed! - last, last: back!.getDynamicProperty("probe:last") === last, ids: back!.getDynamicPropertyIds().sort() });
      back?.remove();
    }
  }
}

system.afterEvents.scriptEventReceive.subscribe(({ id, message }) => {
  if (id !== "probe:unload") return;
  const [rounds, away] = message.split(" ").map(Number) as [number, number];
  Promise.all(Array.from({ length: 9 }, (_, site) => cycle(site, rounds, away)))
    .then(() => { out({ kind: "total", tally }); console.log("UNLOAD_DONE"); }, error => console.log(`UNLOAD_ERROR ${error} ${error?.stack}`));
});
