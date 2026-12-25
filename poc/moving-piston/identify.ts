// 動いているブロックの種類を、動き始めの tick のうちに読む方法を比べる（#1420）。`scriptevent probe:identify go` で始める。
import { BlockPermutation, system, world, type Vector3 } from "@minecraft/server";
import { identified, referenceOffset, type Load } from "./cases.ts";

const dimension = () => world.getDimension("overworld");
const block = (at: Vector3) => dimension().getBlock(at)!;
const show = (at: Vector3) => ({type: block(at).typeId.replace("minecraft:", ""), states: block(at).permutation.getAllStates()});
const attempt = <T>(run: () => T): T | string => { try { return run(); } catch (error) { return String(error); } };
const print = (row: unknown) => console.log(`IDENTIFY ${JSON.stringify(row)}`);
const text = ({x, y, z}: Vector3) => `${x} ${y} ${z}`;
const spot = (i: number) => ({x: 8 + (i % 4) * 14, y: -40, z: 8 + Math.floor(i / 4) * 12});

const label = ([id, states]: Load) => id + (states ? JSON.stringify(states) : "");

/** 動いているブロックの複製と、ピストンの座標がそろう位置に置いた基準の構造物を `testforblocks` で比べ、一致した基準の名前を返す */
function matches(moving: Vector3, piston: Vector3, copy: Vector3): string[] {
  const [x, y, z] = referenceOffset, at = {x: copy.x + piston.x - moving.x - x, y: copy.y + piston.y - moving.y - y, z: copy.z + piston.z - moving.z - z};
  world.structureManager.delete("probe:moving");
  const saved = world.structureManager.createFromWorld("probe:moving", dimension(), moving, moving, {includeEntities: false});
  return identified.flatMap((load, i) => [0, 1].flatMap(expanding => {
    world.structureManager.place(saved, dimension(), copy);
    world.structureManager.place(`je2be:ref_${i}_${expanding}`, dimension(), at);
    const same = attempt(() => dimension().runCommand(`testforblocks ${text(copy)} ${text(copy)} ${text(at)}`).successCount) === 1;
    for (const place of [copy, at]) dimension().setBlockType(place, "minecraft:air");
    return same ? [`${label(load)} expanding=${expanding}`] : [];
  }));
}

function read(i: number, named: Load, moving: Vector3, phase: string): void {
  const load = label(named);
  const piston = spot(i), found = block(moving), aside = {x: piston.x, y: piston.y + 6, z: piston.z + 4};
  world.structureManager.delete("probe:later");
  const saved = world.structureManager.createFromWorld("probe:later", dimension(), moving, moving, {includeEntities: false});
  world.structureManager.place(saved, dimension(), aside);
  print({load, phase, direct: {type: found.typeId, item: attempt(() => found.getItemStack(1, true)?.typeId ?? null), tags: found.getTags(), saved: saved.getBlockPermutation({x: 0, y: 0, z: 0})?.type.id},
    matches: matches(moving, piston, {x: piston.x, y: 20, z: piston.z}), copied: show(aside).type});
  // 構造物から置いた複製は、次の tick に元のブロックになる
  system.run(() => { print({load, phase, copiedNextTick: show(aside)}); block(aside).setType("minecraft:air"); });
}

system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "probe:identify") return;
  const power = (type: string) => { for (const i of identified.keys()) { const at = spot(i); block({...at, x: at.x - 1}).setType(type); } };
  for (const [i, [load, states]] of identified.entries()) {
    const at = spot(i);
    block(at).setPermutation(BlockPermutation.resolve("minecraft:sticky_piston", {facing_direction: 4}));
    block({...at, x: at.x + 1}).setPermutation(BlockPermutation.resolve("minecraft:" + load, states));
  }
  await system.waitTicks(10);
  for (const [phase, offset, type] of [["extend", 2, "minecraft:redstone_block"], ["retract", 1, "minecraft:air"]] as const) {
    const seen = new Set<number>();
    power(type);
    for (let tick = 0; tick < 12; tick++) {
      await system.waitTicks(1);
      for (const [i, load] of identified.entries()) {
        const at = spot(i), moving = {...at, x: at.x + offset};
        if (seen.has(i) || block(moving).typeId !== "minecraft:moving_block") continue;
        seen.add(i); read(i, load, moving, phase);
      }
    }
  }
  print({kind: "end"});
});
