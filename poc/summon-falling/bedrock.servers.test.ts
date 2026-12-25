import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, createDataPack, jsonLines, layFloorSource } from "@je2be/bridge";
import { SCRIPT_API_VERSION } from "@je2be/converter";
import { buildMcstructure, DEFAULT_BLOCK_VERSION, nbt, type NbtTag } from "@je2be/core";
import { cases, place, ticks } from "./cases.ts";

// #1212: falling blocks from a structure, a summonable definition of the fireball, and what scripts see of an item frame.
// JE2BE_FALLING_RECORD=1 rewrites results.bedrock.json.
const resultsFile = new URL("./results.bedrock.json", import.meta.url);
const list = (values: number[]) => nbt.list("float", values.map(nbt.float));
const falling = (name: string, states: Record<string, NbtTag>) => buildMcstructure({ size: [1, 1, 1], blocks: [], fillAir: false, entities: [nbt.compound({
  identifier: nbt.string("minecraft:falling_block"), Pos: list([0.5, 0.5, 0.5]), Rotation: list([0, 0]), Motion: list([0, 0, 0]), Tags: nbt.list("string", []), definitions: nbt.list("string", []),
  UniqueID: { type: "long", value: -4294967296n }, internalComponents: nbt.compound({}),
  FallingBlock: nbt.compound({ name: nbt.string(name), states: nbt.compound(states), version: nbt.int(DEFAULT_BLOCK_VERSION) }), Time: nbt.byte(1),
})] });
const structures = {
  redstone_block: falling("minecraft:redstone_block", {}), pointed_dripstone: falling("minecraft:pointed_dripstone", { dripstone_thickness: nbt.string("tip"), hanging: nbt.byte(1) }),
  frame: buildMcstructure({ size: [1, 1, 1], blocks: [{ pos: [0, 0, 0], name: "minecraft:frame", states: { facing_direction: 1, item_frame_map_bit: false, item_frame_photo_bit: false }, blockEntity: nbt.compound({
    id: nbt.string("ItemFrame"), ItemRotation: nbt.float(0), ItemDropChance: nbt.float(1), Item: nbt.compound({ Name: nbt.string("minecraft:clock"), Count: nbt.byte(1), Damage: nbt.short(0), WasPickedUp: nbt.byte(0) }) }) }] }),
};
const fireball = new URL("../../packages/runtime-host/pack/entities/fireball.json", import.meta.url);
const bedrockBlocks: Record<string, string> = { smooth_stone_slab: "smooth_stone_slab", snow: "snow_layer" };

const script = `
import { system, world } from "@minecraft/server";
${layFloorSource}
const cases = ${JSON.stringify(cases.map((c, i) => ({ ...c, ...place(i), at: c.at && (bedrockBlocks[c.at] ?? c.at) })))};
const out = (name, value) => console.warn("FALL_ROW " + JSON.stringify({name, value}));
const round = n => Math.round(n * 1e3) / 1e3, dim = () => world.getDimension("overworld"), id = b => b.typeId.slice(10);
const tried = f => { try { return f() ?? null; } catch (e) { return String(e).split("\\n")[0]; } };
async function fall({name, block, x, y = -50, z, at, nbt, victim}) {
  if (at) dim().setBlockType({x, y: -59, z}, "minecraft:" + at);
  const golem = victim && dim().spawnEntity("minecraft:iron_golem", {x: x + .5, y: -59, z: z + .5});
  golem?.addEffect("slowness", 9999, {amplifier: 200, showParticles: false});
  const near = () => dim().getEntities({type: "minecraft:falling_block", location: {x: x + .5, y, z: z + .5}, maxDistance: 2.4});
  world.structureManager.place("je2be:" + block, dim(), {x, y: Math.floor(y), z}, {includeBlocks: false});
  const entity = near()[0];
  entity.teleport({x: x + .5, y, z: z + .5}); entity.clearVelocity();
  const path = [], grounded = [];
  for (let tick = 0; tick <= ${ticks}; tick++) {
    if (!entity.isValid) { path.push(null); break; }
    if (nbt === "NoGravity:1b") entity.applyImpulse({x: 0, y: .04, z: 0});
    path.push(round(entity.location.y)); if (entity.isOnGround) grounded.push(tick);
    await system.waitTicks(1);
  }
  if (name === "free") out("free_path", path);
  out(name, {gone: path.indexOf(null), last: path.at(path.at(-1) === null ? -2 : -1), grounded: grounded[0] ?? null, blocks: [-59, -58].map(y => id(dim().getBlock({x, y, z}))),
    drops: dim().getEntities({type: "minecraft:item", location: {x: x + .5, y: -59, z: z + .5}, maxDistance: 2.4}).map(e => id(e.getComponent("minecraft:item").itemStack)),
    ...(golem && {health: golem.getComponent("minecraft:health").currentValue})});
}
async function fire(name, z, motion) {
  const at = {x: 4.5, y: -45, z}, entity = dim().spawnEntity("minecraft:fireball", at);
  if (motion) entity.applyImpulse({x: motion, y: 0, z: 0});
  const path = [];
  for (let tick = 0; tick <= ${ticks}; tick++) { path.push(entity.isValid ? [entity.location.x, entity.location.y, entity.location.z].map(round) : null); await system.waitTicks(1); }
  out(name, motion ? path.slice(0, 6) : path.at(-1));
  if (!motion) out("fire kill", [entity.kill(), entity.isValid]);
}
function frame() {
  dim().setBlockType({x: 40, y: -59, z: 40}, "minecraft:stone");
  world.structureManager.place("je2be:frame", dim(), {x: 40, y: -58, z: 40});
  const block = dim().getBlock({x: 40, y: -58, z: 40}), stack = block.getItemStack(1, true);
  out("frame", {block: id(block), components: block.getComponents().map(c => c.typeId).filter(c => /item|inventory/.test(c)), inventory: tried(() => block.getComponent("minecraft:inventory")),
    stack: stack && [stack.typeId, stack.getLore()], entities: dim().getEntities({location: {x: 40.5, y: -58, z: 40.5}, maxDistance: 1}).length});
}
system.afterEvents.scriptEventReceive.subscribe(({id: event}) => {
  if (event !== "probe:fall") return;
  (async () => {
    dim().runCommand("gamerule domobspawning false");
    for (const x of [0, 32]) await layFloor(dim(), "fill " + [x, -60, 0, x + 31, -60, 63].join(" ") + " stone");
    await system.waitTicks(2);
    await Promise.all([...cases.map(fall), fire("fire", 40.5), fire("fire_moving", 50.5, .1), frame()]);
    out("fire command", tried(() => dim().runCommand("summon fireball 20 -45 40").successCount));
  })().catch(e => out("error", e + e.stack)).finally(() => console.warn("FALL_DONE"));
});
`;

it("lands falling blocks, keeps a fireball still and hides the item of a frame", async () => {
  const pack = createDataPack(structures);
  try {
    const path = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(path, "utf8"));
    manifest.modules.push({ type: "script", language: "javascript", entry: "scripts/main.js", uuid: crypto.randomUUID(), version: [0, 1, 0] });
    manifest.dependencies = [{ module_name: "@minecraft/server", version: SCRIPT_API_VERSION }];
    writeFileSync(path, JSON.stringify(manifest));
    mkdirSync(join(pack, "scripts"));
    mkdirSync(join(pack, "entities"));
    writeFileSync(join(pack, "scripts/main.js"), script);
    writeFileSync(join(pack, "entities/fireball.json"), readFileSync(fireball));
    const bds = await BedrockServer.start({ behaviorPacks: [pack], tickingArea: [0, 0, 63, 63] });
    try {
      bds.console("scriptevent probe:fall x");
      await bds.waitForLog(line => line.includes("FALL_DONE"), 60_000, "probe");
    } finally { await bds.stop(); }
    expect(bds.log.filter(line => /ERROR.*fireball/.test(line))).toEqual([]);
    const rows = Object.fromEntries(jsonLines<{ name: string; value: unknown }>(bds.log, "FALL_ROW").map(({ name, value }) => [name, value]).sort());
    if (process.env.JE2BE_FALLING_RECORD) writeFileSync(resultsFile, "{\n" + Object.entries(rows).map(([key, value]) => ` ${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(",\n") + "\n}\n");
    expect(rows).toEqual(JSON.parse(readFileSync(resultsFile, "utf8")));
  } finally { rmSync(pack, { recursive: true, force: true }); }
}, 120_000);
