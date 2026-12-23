// #997: 真下に支えのないブロックを置き換えると残るか。`scriptevent probe:unsupported go` を受けて UNSUPPORTED を1行ずつ出す。
import { BlockPermutation, BlockVolume, system, world, type Block } from "@minecraft/server";
import { blocks, placementCases } from "./cases.ts";

const dim = () => world.getDimension("overworld");
const run = (command: string): number | string => { try { return dim().runCommand(command).successCount; } catch (error) { return String(error).split("\n")[0]!; } };
const [x, y, z] = [8, 80, 8], lower = `${x} ${y} ${z}`, upper = `${x} ${y + 1} ${z}`;
const at = (dy: number): Block => dim().getBlock({x, y: y + dy, z})!;
const show = ({typeId, permutation}: Block) => {
  const open = permutation.getState("open_bit");
  return typeId.replace("minecraft:", "") + (typeId.endsWith("_door") ? open ? " open" : " closed" : "");
};
const door = (id: string, open: boolean, top: boolean) =>
  `${id} ["minecraft:cardinal_direction"="south","open_bit"=${open},"upper_block_bit"=${top},"door_hinge_bit"=false]`;
const toggle = (dy: number) => { const block = at(dy); block.setPermutation(block.permutation.withState("open_bit", true)); return "set"; };

/** Saves the open door at x+12, or the closed one at x+16. */
const save = (open: boolean) => {
  world.structureManager.delete("je2be:door");
  const from = {x: x + (open ? 12 : 16), y, z};
  world.structureManager.createFromWorld("je2be:door", dim(), from, {...from, y: y + 1});
};
const placeSaved = () => { world.structureManager.place("je2be:door", dim(), {x, y, z}); return "placed"; };
const placeCopy = (open: boolean) => { save(open); return placeSaved(); };

/** Each case starts with a closed door that has been standing for some ticks. An open door stands on stone at x+12 and a closed one at x+16. */
const doorCases: Record<string, (id: string) => unknown> = {
  "none": () => null,
  "setblock lower": id => run(`setblock ${lower} ${door(id, true, false)}`),
  "setblock upper": id => run(`setblock ${upper} ${door(id, true, true)}`),
  "setblock lower and upper": id => [run(`setblock ${lower} ${door(id, true, false)}`), run(`setblock ${upper} ${door(id, true, true)}`)],
  "setblock lower, same state": id => run(`setblock ${lower} ${door(id, false, false)}`),
  "setblock air, then lower and upper": id => [run(`setblock ${lower} air`), run(`setblock ${lower} ${door(id, true, false)}`), run(`setblock ${upper} ${door(id, true, true)}`)],
  "fill lower": id => run(`fill ${lower} ${lower} ${door(id, true, false)}`),
  "clone both": () => run(`clone ${x + 12} ${y} ${z} ${x + 12} ${y + 1} ${z} ${lower}`),
  "structure place both": () => placeCopy(true),
  "structure place both, same state": () => placeCopy(false),
  "structure load both": () => { save(true); return run(`structure load je2be:door ${lower}`); },
  "structure place on air": () => { save(false); run(`fill ${lower} ${upper} air`); return placeSaved(); },
  "structure load on air": () => { save(false); run(`fill ${lower} ${upper} air`); return run(`structure load je2be:door ${lower}`); },
  "setPermutation lower": () => toggle(0),
  "setPermutation upper": () => toggle(1),
  "fillBlocks lower": id => dim().fillBlocks(new BlockVolume({x, y, z}, {x, y, z}), BlockPermutation.resolve(`minecraft:${id}`,
    {"minecraft:cardinal_direction": "south", open_bit: true, upper_block_bit: false, door_hinge_bit: false})).getCapacity(),
};
async function reset(floor: boolean): Promise<void> {
  run(`fill ${x - 2} ${y - 2} ${z - 2} ${x + 2} ${y + 3} ${z + 2} air`);
  if (floor) run(`setblock ${x} ${y - 1} ${z} stone`);
  await system.waitTicks(2);
}
const print = (row: object) => console.log(`UNSUPPORTED ${JSON.stringify(row)}`);

system.afterEvents.scriptEventReceive.subscribe(async ({id: event}) => {
  if (event !== "probe:unsupported") return;
  for (const floor of [true, false]) {
    for (const id of ["iron_door", "wooden_door"]) {
      for (const [dx, open] of [[12, true], [16, false]] as const) {
        run(`setblock ${x + dx} ${y} ${z} air`); run(`setblock ${x + dx} ${y - 1} ${z} stone`);
        run(`setblock ${x + dx} ${y} ${z} ${door(id, open, false)}`); run(`setblock ${x + dx} ${y + 1} ${z} ${door(id, open, true)}`);
      }
      for (const [name, act] of Object.entries(doorCases)) {
        await reset(floor);
        run(`setblock ${lower} ${door(id, false, false)}`);
        await system.waitTicks(5);
        const before = [show(at(0)), show(at(1))];
        let result: unknown;
        try { result = act(id); } catch (error) { result = String(error); }
        await system.waitTicks(5);
        print({block: id, floor, name, before, result, after: [show(at(0)), show(at(1))]});
      }
    }
    for (const [name, [, , first, second]] of Object.entries(blocks)) {
      for (const method of ["setblock", "setPermutation"]) {
        // setPermutation gets the very state that setblock leaves on a full block.
        let wanted: BlockPermutation | undefined;
        if (method === "setPermutation") { await reset(true); run(`setblock ${lower} ${second}`); wanted = at(0).permutation; }
        await reset(floor);
        const placed = run(`setblock ${lower} ${first}`);
        await system.waitTicks(5);
        const before = show(at(0));
        let result: unknown;
        try { result = wanted ? (at(0).setPermutation(wanted), "set") : run(`setblock ${lower} ${second}`); } catch (error) { result = String(error); }
        await system.waitTicks(5);
        print({block: name, floor, name: method, placed, before, result, after: show(at(0))});
      }
    }
  }
  // #1235: placed for the first time, with the support that the direction needs.
  const supported = placementCases.map(({support, supportPlace, ids}) => support === "none" ? 0 : run(`setblock ${supportPlace} ${ids[1]}`));
  await system.waitTicks(5);
  const placed = placementCases.map(({method, place, be, ...at}) =>
    [run(method === "fill" ? `fill ${place} ${place} ${be}` : `setblock ${place} ${be}`), show(dim().getBlock(at)!)]);
  await system.waitTicks(40);
  placementCases.forEach(({block, support, method, x, y, z}, i) =>
    print({block, support, name: method, supported: supported[i], result: placed[i]![0], placed: placed[i]![1], after: show(dim().getBlock({x, y, z})!)}));
  print({name: "end"});
});
