// `scriptevent probe:states` を受けて、地形変換と対応表で食い違う状態を BDS がどう使うかを調べる（#1569）。
import { BlockPermutation, Direction, GameMode, ItemStack, system, world, type Block } from "@minecraft/server";
import { spawnSimulatedPlayer, type SimulatedPlayer } from "@minecraft/server-gametest";
import { body, column, columns, placements, room, vines, type Pos } from "./cases.ts";

type States = Record<string, string | number | boolean>;
const dim = () => world.getDimension("overworld");
const run = (command: string) => { try { return dim().runCommand(command).successCount; } catch (error) { console.log(`STATE_NOTE ${command}: ${error}`); return 0; } };
const at = ([x, y, z]: Pos): Block => dim().getBlock({x, y, z})!;
const put = (pos: Pos, id: string, states: States = {}) =>
  run(`setblock ${pos.join(" ")} ${id}${Object.keys(states).length ? ` [${Object.entries(states).map(([k, v]) => `"${k}"=${JSON.stringify(v)}`).join(",")}]` : ""}`);
const by = ([x, y, z]: Pos, dx: number, dy = 0, dz = 0): Pos => [x + dx, y + dy, z + dz];
const result: Record<string, unknown> = {};

const itemIds: Record<string, string> = {small_dripleaf: "small_dripleaf_block"};
const show = (block: Block) => { const states = block.permutation.getAllStates(); return Object.keys(states).length ? {[block.typeId.replace("minecraft:", "")]: states} : block.typeId.replace("minecraft:", ""); };

async function players() {
  const placed: Record<string, unknown> = {}, grown: Record<string, unknown> = {};
  const jobs: ((player: SimulatedPlayer) => Promise<void>)[] = placements.map(p => async player => {
    put(p.support, p.supportBlock);
    const [x, y, z] = p.player;
    if (y > -60) put([Math.floor(x), y - 1, Math.floor(z)], "stone");
    player.teleport({x, y, z}, {rotation: {x: p.pitch, y: p.yaw}});
    // The body follows the head only up to 45 degrees behind, and a sign under a full block takes its direction. Walking aligns them.
    if (p.supportBlock === "stone" && p.item === "oak_hanging_sign" && p.face === "down") {
      player.moveRelative(0, 1);
      await system.waitTicks(8);
      player.stopMoving();
      player.teleport({x, y, z}, {rotation: {x: p.pitch, y: p.yaw}});
    }
    await system.waitTicks(4);
    const [bx, by, bz] = p.support;
    player.useItemOnBlock(new ItemStack("minecraft:" + (itemIds[p.item] ?? p.item), 1), {x: bx, y: by, z: bz}, (p.face[0]!.toUpperCase() + p.face.slice(1)) as Direction, {x: 0.5, y: p.face === "up" ? 1 : p.face === "down" ? 0 : 0.5, z: 0.5});
    await system.waitTicks(8);
    placed[p.name] = show(at(p.cell));
  });
  // The leaf that a small dripleaf of each direction grows into.
  ["north", "east", "south", "west"].forEach((direction, i) => jobs.push(async player => {
    const cell: Pos = [60, -60, 4 + i * 8];
    put(by(cell, 0, -1), "clay");
    for (const upper_block_bit of [false, true]) at(by(cell, 0, Number(upper_block_bit))).setPermutation(BlockPermutation.resolve("minecraft:small_dripleaf_block", {"minecraft:cardinal_direction": direction, upper_block_bit}));
    player.teleport({x: cell[0] + 0.5, y: -60, z: cell[2] + 2.5}, {rotation: {x: 20, y: 180}});
    await system.waitTicks(4);
    for (let n = 0; n < 40 && at(cell).typeId === "minecraft:small_dripleaf_block"; n++) {
      player.useItemOnBlock(new ItemStack("minecraft:bone_meal", 64), {x: cell[0], y: cell[1], z: cell[2]}, Direction.Up);
      await system.waitTicks(8);
    }
    grown[direction] = at(cell).permutation.getState("minecraft:cardinal_direction") + " " + at(cell).typeId.replace("minecraft:", "");
  }));
  const crew = Array.from({length: 6}, (_, i) => spawnSimulatedPlayer({x: 4 + i, y: -60, z: 43, dimension: dim()}, "S" + i, GameMode.Creative));
  await system.waitTicks(20);
  await Promise.all(crew.map(async player => { for (let job = jobs.shift(); job; job = jobs.shift()) await job(player); }));
  result.placed = Object.fromEntries(placements.map(p => [p.name, placed[p.name]]));
  result.dripleafGrows = grown;
}

/** Changes of `state` over `ticks`, as [tick, value]. */
async function timeline(pos: Pos, state: string, ticks: number): Promise<[number, unknown][]> {
  const seen: [number, unknown][] = [];
  for (let t = 0; t <= ticks; t++) {
    const value = at(pos).permutation.getAllStates()[state];
    if (seen.at(-1)?.[1] !== value) seen.push([t, value]);
    await system.waitTicks(1);
  }
  return seen;
}
const count = (pos: Pos) => { let n = 0; const c = at(pos).getComponent("minecraft:inventory")!.container!; for (let i = 0; i < c.size; i++) n += c.getItem(i)?.amount ?? 0; return n; };

/** What a hopper with each `toggle_bit` moves into the chest under it, without and with a signal. */
async function hoppers() {
  const out: Record<string, unknown> = {};
  await Promise.all([false, true].flatMap(toggle_bit => [false, true].map(async signal => {
    const pos: Pos = [2 + Number(toggle_bit) * 8 + Number(signal) * 4, -40, 2];
    put(by(pos, 0, -1), "chest");
    if (signal) put(by(pos, 1), "redstone_block");
    put(pos, "hopper", {facing_direction: 0, toggle_bit});
    at(pos).getComponent("minecraft:inventory")!.container!.setItem(0, new ItemStack("minecraft:stone", 64));
    const changes = await timeline(pos, "toggle_bit", 60);
    const moved = count(by(pos, 0, -1));
    // The signal goes away, or comes.
    put(by(pos, 1), signal ? "air" : "redstone_block");
    await system.waitTicks(4);
    const before = count(by(pos, 0, -1));
    await system.waitTicks(60);
    out[`toggle_bit ${toggle_bit}, ${signal ? "signal" : "no signal"}`] = {
      values: changes.map(([, value]) => value), moves: moved > 0,
      [signal ? "afterSignalStops" : "afterSignalComes"]: {value: at(pos).permutation.getState("toggle_bit"), moves: count(by(pos, 0, -1)) > before},
    };
  })));
  result.hopper = Object.fromEntries(Object.entries(out).sort());
}

async function bells() {
  const place = (pos: Pos, toggle_bit: boolean) => { put(by(pos, 0, -1), "stone"); put(pos, "bell", {attachment: "standing", direction: 0, toggle_bit}); };
  const out: Record<string, unknown> = {};
  await Promise.all([false, true].map(async toggle_bit => {
    const pos: Pos = [30 + Number(toggle_bit) * 6, -40, 2], seen: unknown[] = [];
    place(pos, toggle_bit);
    const note = async (step: string) => { const changes = await timeline(pos, "toggle_bit", 30); seen.push([step, ...changes.map(([, value]) => value), at(pos).getRedstonePower() ?? 0]); };
    await note("placed");
    for (let i = 0; i < 2; i++) for (const block of ["redstone_block", "air"]) { put(by(pos, 1), block); await note(block); }
    put(by(pos, -1), "stone"); await note("stone");
    out[`toggle_bit ${toggle_bit}`] = seen;
  }));
  result.bell = out;
}

async function growth() {
  const cut: Record<string, unknown> = {}, natural: Record<string, unknown> = {};
  run("gamerule randomtickspeed 0");
  const place = (pos: Pos, id: string, states: States, wet: boolean) => {
    if (!wet) return void put(pos, id, states);
    at(pos).setPermutation(BlockPermutation.resolve("minecraft:" + id, states)); at(pos).setWaterlogged(true);
  };
  // The age 25 of the terrain converter, the 0 of the block table, and a single tip that grows by itself.
  const plans = [25, 0, undefined] as const;
  const cells = plans.flatMap((age, plan) => vines.flatMap((vine, kind) => Array.from({length: columns}, (_, n) => ({age, plan, vine, first: by(column(kind, n), plan * 17)}))));
  for (const {vine, first, age} of cells) {
    const wet = vine.name === "kelp", id = vine.bedrock;
    if (wet) { run(`fill ${first[0] - 1} -60 ${first[2] - 1} ${first[0] + 1} ${-60 + room} ${first[2] + 1} glass`); run(`fill ${first[0]} -60 ${first[2]} ${first[0]} ${-60 + room} ${first[2]} water`); }
    put(by(first, 0, -vine.dy), vine.root);
    for (let i = 0; i < (age === undefined ? 1 : body + 1); i++) place(by(first, 0, i * vine.dy), id, {[vine.age]: age ?? 0}, wet);
  }
  await system.waitTicks(10);
  for (const {vine, first, age} of cells) if (age !== undefined) put(by(first, 0, body * vine.dy), vine.name === "kelp" ? "water" : "air");
  await system.waitTicks(10);
  const ages = (cell: typeof cells[number]) => {
    const list: unknown[] = [];
    for (let i = 0; i <= room; i++) { const b = at(by(cell.first, 0, i * cell.vine.dy)); if (b.typeId !== "minecraft:" + cell.vine.bedrock && !b.typeId.startsWith("minecraft:cave_vines")) break; list.push(b.permutation.getAllStates()[cell.vine.age]); }
    return list;
  };
  const afterCut = new Map(cells.map(cell => [cell, ages(cell)]));
  run("gamerule randomtickspeed 1000");
  await system.waitTicks(300);
  run("gamerule randomtickspeed 0");
  for (const vine of vines) {
    for (const [plan, age] of plans.entries()) {
      const same = cells.filter(cell => cell.vine === vine && cell.plan === plan);
      // The first age is random, and each block on top of another is one older.
      if (age === undefined) natural[vine.name] = {countsUp: same.every(cell => ages(cell).every((value, i, all) => !i || value === (all[i - 1] as number) + 1))};
      else (cut[vine.name] ??= {} as Record<string, unknown>), (cut[vine.name] as Record<string, unknown>)[`body ${age}`] = {
        keepsAge: same.every(cell => afterCut.get(cell)!.length === body && afterCut.get(cell)!.every(value => value === age)), grows: same.some(cell => ages(cell).length > body),
      };
    }
  }
  result.cutVines = cut; result.naturalVines = natural;
}

async function probe() {
  run("gamerule domobspawning false"); run("gamerule commandblockoutput false");
  await Promise.all([players(), hoppers(), bells(), growth()]);
  for (const [name, value] of Object.entries(result)) console.log("STATE_RESULT " + JSON.stringify({[name]: value}));
  console.log("STATE_DONE {}");
}

system.afterEvents.scriptEventReceive.subscribe(({id}) => {
  if (id === "probe:states") probe().catch(error => console.error("STATE_FAILED " + error + error.stack));
});
