// #1477: getBlocks の条件が、指定した種類・状態と違うブロックにも一致する組を調べる。`scriptevent probe:filter go` を受けて FILTER を1行ずつ出す。
import { BlockPermutation, BlockTypes, BlockVolume, system, world, type BlockFilter, type Vector3 } from "@minecraft/server";

const dim = () => world.getDimension("overworld");
const short = (id: string) => id.replace("minecraft:", "");
const print = (row: object) => console.log(`FILTER ${JSON.stringify(row)}`);
const key = ({x, y, z}: Vector3) => `${x} ${y} ${z}`;
/** Every other cell, so that no block touches another one. */
const cell = (i: number): Vector3 => ({x: 2 + i % 30 * 2, y: 80 + Math.floor(i / 900) * 2, z: 2 + Math.floor(i / 30) % 30 * 2});
const box = (count: number) => new BlockVolume({x: 1, y: 79, z: 1}, {x: 61, y: cell(count - 1).y + 1, z: 61});

const fill = (from: Vector3, to: Vector3, id: string) => { for (let y = from.y; y <= to.y; y++) dim().fillBlocks(new BlockVolume({...from, y}, {...to, y}), id); };
const capacity = (volume: BlockVolume, filter: BlockFilter) => dim().getBlocks(volume, filter).getCapacity();
const list = (volume: BlockVolume, filter: BlockFilter) => [...dim().getBlocks(volume, filter).getBlockLocationIterator()];
const sorted = (ids: string[]) => [...new Set(ids)].map(short).sort().join();

/** Air that no block was ever placed near, then the same air after blocks were placed there and removed. */
async function air(): Promise<void> {
  const from = {x: 1, y: 200, z: 1}, to = {x: 14, y: 206, z: 14}, volume = new BlockVolume(from, to), at = {x: 5, y: 203, z: 5};
  const report = (step: string) => print({name: "air", step, volume: volume.getCapacity(), none: capacity(volume, {}), air: capacity(volume, {includeTypes: ["minecraft:air"]}),
    notStone: capacity(volume, {excludeTypes: ["minecraft:stone"]}), notAir: capacity(volume, {excludeTypes: ["minecraft:air"]})});
  report("never written");
  dim().setBlockType(at, "minecraft:stone");
  report("one stone");
  dim().setBlockType(at, "minecraft:air");
  report("stone removed");
  await system.waitTicks(1);
  fill(from, to, "minecraft:stone");
  report("full of stone");
  fill(from, to, "minecraft:air");
  report("all removed");
}

/** Four blocks in a row, before and after a waterlogged block enters the same 16x16x16 section, outside the row. */
async function layers(): Promise<void> {
  const low = {x: 1, y: 160, z: 1}, volume = new BlockVolume(low, {x: 4, y: 160, z: 1});
  const filters: Record<string, BlockFilter> = {
    none: {}, "include air": {includeTypes: ["minecraft:air"]}, "exclude air": {excludeTypes: ["minecraft:air"]},
    "include stone": {includeTypes: ["minecraft:stone"]}, "exclude stone": {excludeTypes: ["minecraft:stone"]},
    "exclude stone permutation": {excludePermutations: [BlockPermutation.resolve("minecraft:stone")]},
    "include stone and glass, exclude stone permutation": {includeTypes: ["minecraft:stone", "minecraft:glass"], excludePermutations: [BlockPermutation.resolve("minecraft:stone")]},
    "exclude air and stone permutation": {excludeTypes: ["minecraft:air"], excludePermutations: [BlockPermutation.resolve("minecraft:stone")]},
    "include water": {includeTypes: ["minecraft:water"]}, "exclude air and water": {excludeTypes: ["minecraft:air", "minecraft:water"]},
  };
  const report = (step: string) => print({name: "layers", step, row: [1, 2, 3, 4].map(x => short(dim().getBlock({...low, x})!.typeId)),
    ...Object.fromEntries(Object.entries(filters).map(([name, filter]) => [name, list(volume, filter).map(({x}) => x)]))});
  dim().setBlockType(low, "minecraft:stone");
  dim().setBlockType({...low, x: 2}, "minecraft:glass");
  dim().setBlockType({...low, x: 3}, "minecraft:oak_fence");
  report("dry section");
  const wet = dim().getBlock({x: 10, y: 165, z: 10})!;
  wet.setType("minecraft:oak_fence");
  wet.setWaterlogged(true);
  report("waterlogged block elsewhere in the section");
  dim().getBlock({...low, x: 3})!.setWaterlogged(true);
  report("the fence is waterlogged too");
  wet.setType("minecraft:air");
  dim().getBlock({...low, x: 3})!.setType("minecraft:oak_fence");
  dim().getBlock({...low, x: 3})!.setWaterlogged(false);
  report("no water left");
  await system.waitTicks(1);
  report("one tick later");
}

/** Every block type once, in its default state. */
async function types(): Promise<void> {
  const ids = BlockTypes.getAll().map(({id}) => id).filter(id => id !== "minecraft:air").sort(), defaults = ids.map(id => BlockPermutation.resolve(id));
  const volume = box(ids.length), unplaced = new Set<string>(), pairs: [string, string][] = [];
  // What Block.matches answers without the world, which the runtime can ask about any two types.
  let started = Date.now();
  const resolved = BlockTypes.getAll().map(({id}) => BlockPermutation.resolve(id));
  const resolving = Date.now() - started;
  started = Date.now();
  const sand = resolved.filter(permutation => permutation.matches("minecraft:sand")).map(({type}) => type.id);
  const matching = Date.now() - started;
  started = Date.now();
  for (const id of ids.slice(0, 600)) resolved.filter(permutation => permutation.type.id !== id && permutation.matches(id));
  print({name: "resolve", types: resolved.length, resolveMs: resolving, matchMs: matching, match600Ms: Date.now() - started, sand: sorted(sand)});
  for (let start = 0; start < ids.length; start += 250) {
    // Put them back within this tick, before gravity or a missing support changes them.
    defaults.forEach((permutation, i) => { const block = dim().getBlock(cell(i))!; if (block.typeId !== ids[i]) block.setPermutation(permutation); });
    ids.forEach((id, i) => { if (dim().getBlock(cell(i))!.typeId !== id) unplaced.add(id); });
    for (const id of ids.slice(start, start + 250)) {
      const matched = resolved.filter(permutation => permutation.matches(id)).map(({type}) => type.id);
      const found = capacity(volume, {includeTypes: [id]}) === 1 && matched.length === 1 ? [id] : list(volume, {includeTypes: [id]}).map(at => dim().getBlock(at)!.typeId);
      if (sorted(found) === short(id) && matched.length === 1) continue;
      const permutations = list(volume, {includePermutations: [BlockPermutation.resolve(id)]}).map(at => dim().getBlock(at)!.typeId);
      print({name: "type", id: short(id), includeTypes: sorted(found), matches: sorted(matched), includePermutations: sorted(permutations)});
      if (!unplaced.has(id)) for (const other of matched) if (other !== id) pairs.push([id, other]);
    }
    await system.waitTicks(1);
  }
  print({name: "types", total: ids.length, unplaced: sorted([...unplaced])});
  defaults.forEach((_, i) => dim().getBlock(cell(i))!.setType("minecraft:air"));

  // The commands and the exclusion, for each pair that matches.
  const at = {x: 8, y: 180, z: 8}, where = key(at), one = new BlockVolume(at, at);
  for (const [id, other] of pairs) {
    dim().setBlockPermutation(at, BlockPermutation.resolve(other));
    const row = {name: "pair", id: short(id), other: short(other), excludeTypes: capacity(one, {excludeTypes: [id]}) === 0,
      excludePermutations: capacity(one, {excludePermutations: [BlockPermutation.resolve(id)]}) === 0,
      includeWithoutOther: capacity(one, {includeTypes: [id], excludeTypes: [other]}),
      ifBlock: dim().runCommand(`execute if block ${where} ${id}`).successCount, fill: dim().runCommand(`fill ${where} ${where} bedrock replace ${id}`).successCount};
    dim().setBlockPermutation(at, BlockPermutation.resolve(id));
    print({...row, selfWithoutOther: capacity(one, {includeTypes: [id], excludeTypes: [other]})});
  }
}

system.afterEvents.scriptEventReceive.subscribe(async ({id: event}) => {
  if (event !== "probe:filter") return;
  try {
    await air();
    await layers();
    await types();
  } catch (error) { print({name: "error", error: String(error), stack: (error as Error).stack}); }
  print({name: "end"});
});
