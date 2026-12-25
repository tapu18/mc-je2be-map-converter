// `scriptevent probe:plates` を受けて、感圧板の redstone_signal と、全ブロックの状態の値を調べる（#1512）。
import { BlockPermutation, BlockStates, BlockTypes, GameMode, ItemStack, system, world, type Entity, type Vector3 } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const short = (id: string) => id.replace("minecraft:", "");
const dim = () => world.getDimension("overworld");
const signal = (at: Vector3) => dim().getBlock(at)!.permutation.getState("redstone_signal") as number;
const centre = ({x, y, z}: Vector3) => ({x: x + 0.5, y: y + 0.1, z: z + 0.5});

const cell = (i: number, row: number): Vector3 => ({x: 2 + i * 3, y: -60, z: 2 + row * 4});

/** An item that stays where it is dropped. */
const drop = (at: Vector3, id: string): Entity => {
  const item = dim().spawnItem(new ItemStack("minecraft:" + id), centre(at));
  item.clearVelocity();
  return item;
};

/** The values that the cells take while `run` holds entities on them, then the values after they leave. */
async function pressed(cells: Vector3[], enter: () => Entity[]): Promise<{on: number[][]; wire: number[]; after: number[]}> {
  const entities = enter(), seen = cells.map(() => new Set<number>()), wire = cells.map(() => 0);
  for (let t = 0; t < 40; t++) {
    await system.waitTicks(1);
    cells.forEach((at, i) => { seen[i]!.add(signal(at)); wire[i] = Math.max(wire[i]!, signal({...at, z: at.z + 1})); });
  }
  for (const entity of entities) entity.typeId === "minecraft:player" ? entity.teleport({x: 60, y: -60, z: 60}) : entity.remove();
  await system.waitTicks(40);
  return {on: seen.map(values => [...values].filter(value => value).sort((a, b) => a - b)), wire, after: cells.map(signal)};
}

const place = (at: Vector3, id: string, value = 0) => {
  dim().getBlock({...at, z: at.z + 1})!.setType("minecraft:redstone_wire");
  dim().runCommand(`setblock ${at.x} ${at.y} ${at.z} ${id} ["redstone_signal"=${value}]`);
};

async function probe() {
  const plates = BlockTypes.getAll().map(type => type.id).filter(id => id.endsWith("_pressure_plate")).sort();
  const items = ["stick", "stone", "apple", "clock", "bone", "arrow", "coal", "egg", "bowl", "book", "clay", "dirt"];
  const enter: Record<string, (at: Vector3) => Entity[]> = {
    item: at => [drop(at, "stick")],
    armor_stand: at => [dim().spawnEntity("minecraft:armor_stand", centre(at))],
    items3: at => items.slice(0, 3).map(id => drop(at, id)),
    items12: at => items.map(id => drop(at, id)),
  };
  const entered: Record<string, Record<string, unknown>> = Object.fromEntries(plates.map(id => [short(id), {}]));
  await Promise.all(Object.entries(enter).map(async ([name, spawn], row) => {
    const cells = plates.map((_, i) => cell(i, row));
    cells.forEach((at, i) => place(at, plates[i]!));
    await system.waitTicks(5);
    const {on, wire, after} = await pressed(cells, () => cells.flatMap(spawn));
    plates.forEach((id, i) => { entered[short(id)]![name] = {on: on[i], wire: wire[i], after: after[i]}; });
  }));
  // One player per plate, so that all of them step at once.
  const cells = plates.map((_, i) => cell(i, 5));
  cells.forEach((at, i) => place(at, plates[i]!));
  const players = plates.map((_, i) => spawnSimulatedPlayer({x: 4 + i * 2, y: -60, z: 40, dimension: dim()}, "P" + i, GameMode.Survival));
  await system.waitTicks(10);
  const player = await pressed(cells, () => players.map((p, i) => { p.teleport(centre(cells[i]!)); return p; }));
  plates.forEach((id, i) => { entered[short(id)]!.player = {on: player.on[i], wire: player.wire[i], after: player.after[i]}; });

  // Placed pressed with nothing on it, then stepped on.
  const placed: Record<string, unknown> = {};
  await Promise.all([1, 15].map(async (value, n) => {
    const at = plates.map((_, i) => cell(i, 7 + n));
    at.forEach((p, i) => place(p, plates[i]!, value));
    await system.waitTicks(2);
    const now = at.map(signal);
    // The wire takes 2 or 3 ticks to turn on (`wireDelay`), so it is read well after that (#1530).
    await system.waitTicks(8);
    const wire = at.map(p => signal({...p, z: p.z + 1}));
    await system.waitTicks(52);
    const later = at.map(signal);
    const stepped = await pressed(at, () => at.flatMap(enter.armor_stand!));
    plates.forEach((id, i) => { placed[`${short(id)} ${value}`] = {now: now[i], wire: wire[i], later: later[i], stepped: stepped.on[i], after: stepped.after[i]}; });
  }));
  // Ticks from placing a pressed plate until the wire beside it turns on, for plates placed one tick apart.
  const wireDelay = await Promise.all([0, 1].map(async phase => {
    await system.waitTicks(1 + phase);
    const at = cell(phase * 2, 10);
    place(at, "minecraft:stone_pressure_plate", 15);
    for (let t = 1; t <= 20; t++) {
      await system.waitTicks(1);
      if (signal({...at, z: at.z + 1})) return t;
    }
    return -1;
  }));
  // Which of the two is slower depends on the tick that the probe happens to start on.
  wireDelay.sort((a, b) => a - b);
  console.log("PLATE_RESULT " + JSON.stringify({entered, placed, wireDelay}));

  const valid = new Map(BlockStates.getAll().map(state => [state.id, state.validValues]));
  let part: Record<string, unknown> = {}, count = 0;
  for (const {id} of BlockTypes.getAll()) {
    let base: BlockPermutation;
    try { base = BlockPermutation.resolve(id); } catch { continue; }
    part[id] = Object.fromEntries(Object.keys(base.getAllStates()).map(name => [name, valid.get(name)!.filter(value => {
      try { return base.withState(name as never, value as never).getState(name as never) === value; } catch { return false; }
    })]));
    if (++count % 40 === 0) { console.log("PLATE_STATES " + JSON.stringify(part)); part = {}; await system.waitTicks(1); }
  }
  console.log("PLATE_STATES " + JSON.stringify(part));
  console.log("PLATE_DONE {}");
}

system.afterEvents.scriptEventReceive.subscribe(({id}) => {
  if (id === "probe:plates") probe().catch(error => console.error("PLATE_FAILED " + error + error.stack));
});
