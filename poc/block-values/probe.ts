// `scriptevent probe:values` を受けて、BE の動作で対応表にない状態の値になるブロックを調べる（#1521）。
import { BlockPermutation, Direction, GameMode, ItemStack, system, world, type Block, type Vector3 } from "@minecraft/server";
import { spawnSimulatedPlayer, type SimulatedPlayer } from "@minecraft/server-gametest";
import { unmapped } from "../pressure-plate/results.json";

type Value = string | number | boolean;
type States = Record<string, Value>;
/** Block → state → the values that the block table lacks. */
const missing = new Map<string, Map<string, Set<Value>>>();
for (const [state, groups] of Object.entries(unmapped as Record<string, {values: Value[]; blocks: string[]}[]>)) {
  if (state === "redstone_signal" || state === "liquid_depth") continue; // #1512, #340
  for (const {values, blocks} of groups) for (const id of blocks) {
    if (!missing.has(id)) missing.set(id, new Map());
    missing.get(id)!.set(state, new Set(values));
  }
}
const short = (id: string) => id.replace("minecraft:", "");
const dim = () => world.getDimension("overworld");
const run = (command: string) => { try { return dim().runCommand(command).successCount; } catch (error) { console.log(`VALUE_NOTE ${command}: ${error}`); return 0; } };
const at = (p: Vector3, x = 0, y = 0, z = 0): Vector3 => ({x: p.x + x, y: p.y + y, z: p.z + z});
const put = (p: Vector3, id: string, states: States = {}) =>
  run(`setblock ${p.x} ${p.y} ${p.z} ${id}${Object.keys(states).length ? ` [${Object.entries(states).map(([k, v]) => `"${k}"=${JSON.stringify(v)}`).join(",")}]` : ""}`);

/** Scenario → block → state → every value seen, for the blocks and states of `missing`. */
const seen: Record<string, Record<string, Record<string, Value[]>>> = {};
function see(scenario: string, block: Block | undefined) {
  if (!block) return;
  const id = short(block.typeId), states = missing.get(id);
  if (!states) return;
  const all = block.permutation.getAllStates() as States;
  for (const state of states.keys()) {
    const values = ((seen[scenario] ??= {})[id] ??= {})[state] ??= [];
    if (!values.includes(all[state]!)) values.push(all[state]!);
  }
}
const cauldron: Record<string, unknown> = {}, bamboo: Record<string, unknown> = {};
const watch = async (scenario: string, cells: Vector3[], ticks: number, each?: (t: number) => void) => {
  for (let t = 0; t < ticks; t++) {
    each?.(t);
    for (const p of cells) see(scenario, dim().getBlock(p));
    await system.waitTicks(1);
  }
};

// Players place every kind of block in open air at y=-60, one job at a time each.
type Job = (player: SimulatedPlayer, cell: Vector3) => Promise<void>;
const jobs: Job[] = [];
const sides = [[0, 2, 180], [-2, 0, -90], [0, -2, 0], [2, 0, 90]] as const;
async function use(player: SimulatedPlayer, item: ItemStack, on: Vector3, face: Direction, side = 0, high = 0.5): Promise<boolean> {
  const [dx, dz, yaw] = sides[side]!;
  player.teleport({x: on.x + 0.5 + dx, y: -60, z: on.z + 0.5 + dz}, {rotation: {x: 20, y: yaw}});
  await system.waitTicks(3);
  const ok = player.useItemOnBlock(item, on, face, {x: 0.5, y: high, z: 0.5});
  await system.waitTicks(9);
  return ok;
}
const around = (cell: Vector3) => { const list: Vector3[] = []; for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) for (let y = 0; y <= 3; y++) list.push(at(cell, x, y, z)); return list; };
const clear = (cell: Vector3) => run(`fill ${cell.x - 3} -60 ${cell.z - 3} ${cell.x + 3} -56 ${cell.z + 3} air`);

const itemOf = (id: string) => {
  const alias: Record<string, string> = {wall_sign: "oak_sign", darkoak_wall_sign: "dark_oak_sign", wall_banner: "banner", trip_wire: "string", unpowered_comparator: "comparator", redstone_torch: "redstone_torch"};
  for (const name of [alias[id], id.replace("_wall_sign", "_sign"), id]) if (name) try { return new ItemStack("minecraft:" + name, 64); } catch { /* no such item */ }
  return undefined;
};
function placements() {
  for (const id of missing.keys()) {
    if (/leaves|_crop$|stem$|_berry_bush|beetroot|^(portal|soul_fire|bedrock|structure_block|unlit_|powered_|cave_vines)/.test(id)) continue;
    const item = itemOf(id);
    if (!item) { console.log("VALUE_NOTE no item " + id); continue; }
    const slab = /double.*slab/.test(id);
    if (slab) {
      const single = id.replace("double_cut_copper", "cut_copper").replace("_double_slab", "_slab");
      let stack: ItemStack;
      try { stack = new ItemStack("minecraft:" + single, 64); } catch { console.log("VALUE_NOTE no slab " + single); continue; }
      for (const half of ["bottom", "top"]) jobs.push(async (player, cell) => {
        put(at(cell, 0, 1), single, {"minecraft:vertical_half": half});
        await use(player, stack, at(cell, 0, 1), half === "bottom" ? Direction.Up : Direction.Down);
        for (const p of around(cell)) see("player_places", dim().getBlock(p));
      });
      continue;
    }
    const plant = /petals|wildflowers|leaf_litter|bamboo/.test(id), base = plant ? "grass_block" : "stone";
    const attempt = (y: number, face: Direction, side: number, twice = false): Job => async (player, cell) => {
      put(at(cell, 0, y), base);
      await use(player, item, at(cell, 0, y), face, side);
      if (twice) for (let i = 0; i < 5; i++) await use(player, item, at(cell, 0, y + 1), Direction.Up, side);
      for (const p of around(cell)) see("player_places", dim().getBlock(p));
    };
    for (let side = 0; side < 4; side++) jobs.push(attempt(0, Direction.Up, side, plant && side === 0));
    [Direction.South, Direction.West, Direction.North, Direction.East].forEach((face, side) => jobs.push(attempt(1, face, side)));
    jobs.push(attempt(3, Direction.Down, 0));
  }
}
function uses() {
  const bone = new ItemStack("minecraft:bone_meal", 64);
  const meal = (scenario: string, id: string, states: States, soil: string, times: number, up = 0) => jobs.push(async (player, cell) => {
    put(at(cell, 0, 0), soil); put(at(cell, 0, 1 + up), id, states);
    for (let i = 0; i < times; i++) { see(scenario, dim().getBlock(at(cell, 0, 1 + up))); await use(player, bone, at(cell, 0, 1 + up), Direction.Up); }
    for (let y = 0; y < 5; y++) see(scenario, dim().getBlock(at(cell, 0, y)));
  });
  for (let n = 0; n < 2; n++) {
    for (const id of ["beetroot", "torchflower_crop", "pitcher_crop"]) meal("bone_meal", id, {growth: 0}, "farmland", 9);
    meal("bone_meal", "sweet_berry_bush", {growth: 0}, "grass_block", 9);
    for (const id of ["pink_petals", "wildflowers", "leaf_litter"]) meal("bone_meal", id, {growth: 0}, "grass_block", 6);
    for (const id of ["melon_stem", "pumpkin_stem"]) meal("bone_meal", id, {growth: 0}, "farmland", 4);
  }
  // The comparator output of each water level, and the level after a glass bottle. First, before other jobs leave falling blocks.
  for (let level = 0; level <= 6; level++) jobs.unshift(async (player, cell) => {
    put(at(cell, 1, -1), "stone"); put(at(cell, 2, -1), "stone");
    put(cell, "cauldron", {cauldron_liquid: "water", fill_level: level});
    put(at(cell, 1), "unpowered_comparator", {"minecraft:cardinal_direction": "west"}); put(at(cell, 2), "redstone_wire");
    await system.waitTicks(6);
    const output = dim().getBlock(at(cell, 2))!.permutation.getState("redstone_signal");
    player.setGameMode(GameMode.Survival);
    player.setItem(new ItemStack("minecraft:glass_bottle", 1), 0, true);
    player.teleport({x: cell.x + 0.5, y: -60, z: cell.z + 2.5}, {rotation: {x: 20, y: 180}});
    await system.waitTicks(5);
    player.interactWithBlock(cell, Direction.South);
    await system.waitTicks(10);
    cauldron[level] = {output, afterBottle: dim().getBlock(cell)!.permutation.getState("fill_level")};
    player.setGameMode(GameMode.Creative);
  });
  jobs.push(async (player, cell) => {
    put(at(cell, 0, 0), "grass_block"); put(at(cell, 0, 1), "short_grass");
    for (let i = 0; i < 3; i++) { await use(player, new ItemStack("minecraft:snow_layer", 9), at(cell, 0, 1), Direction.Up); see("snow_on_grass", dim().getBlock(at(cell, 0, 1))); }
  });
  jobs.push(async (player, cell) => {
    for (let x = -1; x <= 2; x++) for (let y = 0; y <= 4; y++) if (x < 0 || x > 1 || y === 0 || y === 4) put(at(cell, x, y), "obsidian");
    await use(player, new ItemStack("minecraft:flint_and_steel", 1), cell, Direction.Up);
    for (const p of around(cell)) see("portal_lit", dim().getBlock(p));
  });
  jobs.push(async (player, cell) => {
    put(cell, "soul_sand");
    await use(player, new ItemStack("minecraft:flint_and_steel", 1), cell, Direction.Up);
    for (let t = 0; t < 40; t++) { see("soul_fire_lit", dim().getBlock(at(cell, 0, 1))); await system.waitTicks(1); }
  });
  for (const cap of ["brown", "red"]) jobs.push(async (player, cell) => {
    run(`fill ${cell.x - 3} -60 ${cell.z - 3} ${cell.x + 3} -52 ${cell.z + 3} air`);
    put(cell, "mycelium"); put(at(cell, 0, 1), cap + "_mushroom");
    for (let i = 0; i < 12 && dim().getBlock(at(cell, 0, 1))?.typeId.endsWith("_mushroom"); i++) await use(player, bone, at(cell, 0, 1), Direction.Up);
    for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) for (let y = 1; y < 9; y++) see("huge_mushroom", dim().getBlock(at(cell, x, y, z)));
    run(`fill ${cell.x - 3} -60 ${cell.z - 3} ${cell.x + 3} -52 ${cell.z + 3} air`);
  });
}

async function players() {
  placements(); uses();
  const total = jobs.length, crew = Array.from({length: 24}, (_, i) => ({
    cell: {x: 4 + (i % 8) * 8, y: -60, z: 4 + Math.floor(i / 8) * 8},
    player: spawnSimulatedPlayer({x: 4 + (i % 8) * 8, y: -60, z: 6 + Math.floor(i / 8) * 8, dimension: dim()}, "P" + i, GameMode.Creative),
  }));
  await system.waitTicks(20);
  await Promise.all(crew.map(async ({cell, player}) => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      clear(cell);
      try { await job(player, cell); } catch (error) { console.log("VALUE_NOTE job " + error); }
    }
    clear(cell);
  }));
  console.log(`VALUE_NOTE jobs ${total} at tick ${system.currentTick}`);
}

/** Random ticks, neighbour updates, signals and falling, on a floor at y=-41 under the sky. */
async function unattended() {
  run("fill 0 -41 0 63 -41 63 grass_block");
  let n = 0;
  const next = (gap = 4): Vector3 => { const i = n++; return {x: 2 + (i % 15) * gap, y: -40, z: 2 + Math.floor(i / 15) * gap}; };
  const groups: Promise<void>[] = [];
  // Each kind of block as the block table has it, with a neighbour that comes and goes.
  const updated: Vector3[] = [];
  for (const id of missing.keys()) {
    if (/leaves|bamboo|cauldron|beetroot|_crop$|_stem$|berry_bush|double.*slab|portal|structure_block|cave_vines|sign|glazed/.test(id)) continue;
    const p = next();
    const states: States = /torch$/.test(id) ? {torch_facing_direction: "top"} : id === "scaffolding" ? {stability: 0, stability_check: true} : id === "trip_wire" ? {suspended_bit: true} : id.startsWith("suspicious") ? {hanging: false} : id === "pumpkin" ? {"minecraft:cardinal_direction": "north"} : id === "powered_comparator" ? {output_lit_bit: true} : /head$|skull$/.test(id) ? {facing_direction: 1} : id === "wall_banner" ? {facing_direction: 2} : {};
    put(p, id, states);
    updated.push(p);
  }
  groups.push(watch("neighbour_and_random_ticks", updated, 500, t => { if (t % 20 === 5) for (const p of updated) put(at(p, 1), t % 40 === 5 ? "stone" : "air"); }));
  // Leaves whose log goes away.
  const leaves = [...missing.keys()].filter(id => /leaves/.test(id)).flatMap(id => [false, true].map(persistent_bit => {
    const p = next(); put(p, "oak_log"); put(at(p, 0, 1), id, {persistent_bit, update_bit: false}); return p;
  }));
  const canopy = leaves.map(p => at(p, 0, 1));
  groups.push((async () => {
    await watch("leaves_with_log", canopy, 100);
    for (const p of leaves) put(p, "air");
    await watch("leaves_without_log", canopy, 150);
  })());
  // Crops.
  const crops: Vector3[] = [];
  for (let i = 0; i < 4; i++) for (const id of ["beetroot", "torchflower_crop", "pitcher_crop", "sweet_berry_bush", "pumpkin_stem", "melon_stem"]) {
    const p = next(); put(at(p, 0, -1), id.endsWith("bush") ? "grass_block" : "farmland", id.endsWith("bush") ? {} : {moisturized_amount: 7}); put(at(p, 0, -1, 1), "water"); put(p, id);
    crops.push(p, at(p, 0, 1), at(p, 1), at(p, -1), at(p, 0, 0, -1));
  }
  groups.push(watch("random_growth", crops, 900));
  const stalks = [next(), next()], vines = Array.from({length: 10}, () => next());
  for (const p of stalks) { put(at(p, 0, -1), "grass_block"); put(p, "bamboo_sapling"); }
  for (const p of vines) { put(at(p, 0, 10), "stone"); put(at(p, 0, 9), "cave_vines"); }
  const column = (p: Vector3) => Array.from({length: 14}, (_, y) => at(p, 0, y));
  groups.push(watch("bamboo_growth", stalks.flatMap(column), 900), watch("cave_vines_growth", vines.flatMap(column), 900));
  // Whether a stalk grows by its top's age_bit, and the thickness and age_bit of a grown stalk.
  const tops = [false, true].flatMap(age_bit => Array.from({length: 4}, () => ({age_bit, p: next()})));
  for (const {age_bit, p} of tops) {
    put(at(p, 0, -1), "grass_block");
    for (let y = 0; y < 3; y++) put(at(p, 0, y), "bamboo", {age_bit, bamboo_leaf_size: y ? "small_leaves" : "no_leaves", bamboo_stalk_thickness: "thin"});
  }
  groups.push((async () => {
    await system.waitTicks(400);
    for (const age_bit of [false, true]) bamboo[`age_bit ${age_bit} grows`] = tops.filter(top => top.age_bit === age_bit).map(({p}) => dim().getBlock(at(p, 0, 3))!.typeId === "minecraft:bamboo");
    await system.waitTicks(500);
    const combinations = new Set<string>();
    for (const p of stalks.flatMap(column)) {
      const block = dim().getBlock(p)!;
      if (block.typeId === "minecraft:bamboo") combinations.add(`${block.permutation.getState("bamboo_stalk_thickness")} ${block.permutation.getState("age_bit")}`);
    }
    bamboo.grown = [...combinations].sort();
  })());
  // Comparator with a signal that comes and goes.
  const comparator = next();
  put(comparator, "unpowered_comparator");
  groups.push(watch("comparator_signal", [comparator], 80, t => { if (t % 40 === 10) for (const z of [-1, 1]) put(at(comparator, 0, 0, z), t === 10 ? "redstone_block" : "air"); }));
  // Falling blocks, and snow that falls into grass.
  const gravel = next(), snow = next();
  put(gravel, "stone"); put(at(gravel, 0, 3), "suspicious_gravel"); put(at(gravel, 1, 0), "suspicious_sand");
  put(snow, "short_grass"); put(at(snow, 0, 3), "stone"); put(at(snow, 0, 4), "snow_layer"); put(at(snow, 0, 3), "air");
  groups.push(watch("falling", [gravel, snow].flatMap(column), 80));
  const drip = next();
  put(drip, "cauldron");
  put(at(drip, 0, 4), "stone"); put(at(drip, 0, 5), "water"); put(at(drip, 0, 3), "pointed_dripstone", {hanging: true, dripstone_thickness: "tip"});
  const rain = next(); put(rain, "cauldron");
  run("weather rain 100000");
  groups.push(watch("cauldron_drip", [drip], 900), watch("cauldron_rain", [rain], 900));
  const golem = next(); dim().spawnEntity("minecraft:snow_golem", {x: golem.x + 1, y: -40, z: golem.z + 1});
  const trail: Vector3[] = []; for (let x = -1; x <= 2; x++) for (let z = -1; z <= 2; z++) trail.push(at(golem, x, 0, z));
  groups.push(watch("snow_golem", trail, 200));
  await Promise.all(groups);
}

async function probe() {
  run("gamerule randomtickspeed 1000"); run("gamerule domobspawning false"); run("gamerule dodaylightcycle false"); run("time set noon"); run("gamerule commandblockoutput false");
  const defaults: Record<string, States> = {};
  for (const [id, states] of missing) {
    const all = BlockPermutation.resolve(id).getAllStates() as States;
    for (const [state, values] of states) if (values.has(all[state]!)) (defaults[id] ??= {})[state] = all[state]!;
  }
  console.log("VALUE_DEFAULTS " + JSON.stringify(defaults));
  await Promise.all([players(), unattended()]);
  console.log("VALUE_MEANING " + JSON.stringify({cauldron, bamboo}));
  for (const [scenario, blocks] of Object.entries(seen)) console.log("VALUE_SEEN " + JSON.stringify({[scenario]: blocks}));
  console.log("VALUE_DONE {}");
}

system.afterEvents.scriptEventReceive.subscribe(({id}) => {
  if (id === "probe:values") probe().catch(error => console.error("VALUE_FAILED " + error + error.stack));
});
