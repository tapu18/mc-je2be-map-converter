import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { layFloorSource } from "../../bridge/src/poc-kit.ts";
import { signClickKey, type SignClickTable } from "@je2be/core";
import { writeInitPack } from "@je2be/converter";

// #1199: which block writes keep the block entity of a sign or of a container with a loot table.
const plainSign = 38;
/** Java command (none for a structure, which was not compared), Bedrock command (`@` is the position) and whether the sign stays. */
const writes: [java: string | undefined, bedrock: string, kept: boolean][] = [
  ["setblock @ oak_sign[rotation=0]", 'setblock @ standing_sign ["ground_sign_direction"=0]', true],
  ["setblock @ oak_sign[rotation=1]", 'setblock @ standing_sign ["ground_sign_direction"=1]', true],
  ["fill @ @ oak_sign[rotation=1]", 'fill @ @ standing_sign ["ground_sign_direction"=1]', true],
  ["setblock @ oak_sign[rotation=0] destroy", 'setblock @ standing_sign ["ground_sign_direction"=0] destroy', false],
  ["setblock @ oak_sign[rotation=1] destroy", 'setblock @ standing_sign ["ground_sign_direction"=1] destroy', false],
  ["fill @ @ oak_sign[rotation=0] destroy", 'fill @ @ standing_sign ["ground_sign_direction"=0] destroy', false],
  [`clone ${plainSign} 80 5 ${plainSign} 80 5 @`, `clone ${plainSign} 80 5 ${plainSign} 80 5 @`, false],
  [undefined, 'structure load "probe:sign" @', false],
];
const xOf = (index: number) => 1 + 2 * index;
const at = (index: number) => `${xOf(index)} 80 5`;
const kept = writes.map(([, , stays]) => stays);

it("keeps or replaces the block entity as measured in Java 26.3", async () => {
  const java = await JavaServer.start();
  try {
    const run = (command: string) => java.exec(command);
    await run("fill 0 79 0 40 79 14 stone");
    const signs: boolean[] = [];
    await run(`setblock ${plainSign} 80 5 oak_sign`);
    for (const [index, [command]] of writes.entries()) {
      if (command === undefined) continue;
      await run(`setblock ${at(index)} oak_sign[rotation=0]{front_text:{messages:["a","","",""]}}`);
      await run(command.replaceAll("@", at(index)));
      signs.push((await run(`data get block ${at(index)} front_text.messages[0]`)).endsWith('"a"'));
    }
    expect(signs).toEqual(writes.filter(([command]) => command !== undefined).map(([, , stays]) => stays));

    // A container that nobody opened yet. A table wins over items written beside it.
    const table = async (command: string) => {
      await run('setblock 1 80 9 barrel[facing=up]{LootTable:"minecraft:chests/simple_dungeon"}');
      await run(command);
      const data = await run("data get block 1 80 9");
      await run("setblock 1 80 9 air");
      return [data.includes("LootTable"), data.includes("Items")];
    };
    const item = '{Slot:0b,id:"minecraft:stone",count:1}';
    for (const command of ["setblock 1 80 9 barrel[facing=up]", "setblock 1 80 9 barrel[facing=north]", "fill 1 80 9 1 80 9 barrel[facing=north]",
      `data modify block 1 80 9 Items append value ${item}`, `data modify block 1 80 9 Items set value [${item}]`, `data merge block 1 80 9 {Items:[${item}]}`]) {
      expect(await table(command), command).toEqual([true, false]);
    }
    await run("setblock 3 80 9 barrel");
    for (const command of ["setblock 1 80 9 barrel[facing=north] destroy", `setblock 1 80 9 barrel[facing=up]{Items:[${item}]}`, "clone 3 80 9 3 80 9 1 80 9", "data remove block 1 80 9 LootTable"]) {
      expect(await table(command), command).toEqual([false, true]);
    }
    await run('setblock 1 80 9 barrel{LootTable:"minecraft:chests/simple_dungeon"}');
    await run("clone 1 80 9 1 80 9 5 80 9");
    expect(await run("data get block 5 80 9 LootTable")).toContain("simple_dungeon");
  } finally { await java.stop(); }

  const dir = mkdtempSync(join(paths.servers, "sign-overwrite-"));
  try {
    // The line cannot be decoded, so a click does nothing but cancel the sign editor.
    const line = [{command: "probe"}];
    const signClicks: SignClickTable = writes.map((_, index) => [signClickKey("minecraft:overworld", [xOf(index), 80, 5]), {id: "minecraft:standing_sign", front: line, back: line, yaw: 0, center: [0.5, 0.5]}]);
    writeInitPack(dir, {objectives: [], datapacks: {schemaVersion: 1, packs: []}, signClicks});
    const pack = join(dir, "behavior_packs/je2be_init");
    const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules[0].entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts/probe.js"), `
import { Direction, GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import * as main from "./main.js";
${layFloorSource}
const writes = ${JSON.stringify(writes.map(([, bedrock], index) => bedrock.replaceAll("@", at(index))))};
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id !== "probe:overwrite") return;
 try {
  for (let i = 0; i < 200 && !main.session; i++) await system.waitTicks(1);
  if (!main.session) throw Error("runtime session did not start");
  const dim = world.getDimension("overworld"), sign = 'standing_sign ["ground_sign_direction"=0]';
  await layFloor(dim, "fill 0 79 0 40 79 14 stone");
  dim.runCommand("setblock ${plainSign} 80 5 "+sign);
  dim.runCommand('structure save "probe:sign" ${plainSign} 80 5 ${plainSign} 80 5 false memory');
  const block = i => dim.getBlock({x: 1 + 2 * i, y: 80, z: 5});
  for (let i = 0; i < writes.length; i++) {
   dim.runCommand("setblock "+(1 + 2 * i)+" 80 5 "+sign);
   block(i).getComponent("minecraft:sign").setText("a");
  }
  for (const command of writes) main.nativeCommand("overworld", command, "synchronous");
  const text = writes.map((_, i) => block(i).getComponent("minecraft:sign").getText() === "a");
  const opened = new Set();
  world.afterEvents.playerInteractWithBlock.subscribe(e => opened.add(e.block.x));
  const p = spawnSimulatedPlayer({dimension: dim, x: 8.5, y: 80, z: 8.5}, "SignProbe", GameMode.Survival);
  await system.waitTicks(5);
  const clicks = [];
  for (let i = 0; i < writes.length; i++) {
   p.teleport({x: 1.5 + 2 * i, y: 80, z: 8.5}, {rotation: {x: 0, y: 180}});
   await system.waitTicks(10);
   p.useItemOnBlock(new ItemStack("minecraft:stick"), {x: 1 + 2 * i, y: 80, z: 5}, Direction.South, {x: 0.5, y: 0.5, z: 0.5});
   await system.waitTicks(3);
   clicks.push(!opened.has(1 + 2 * i));
  }
  console.warn("OVERWRITE_RESULT "+JSON.stringify({text, clicks}));
 } catch (e) { console.warn("OVERWRITE_ERROR "+e+e.stack); }
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack]});
    try {
      await bds.exec("tickingarea add 0 79 0 47 81 15 overwrite");
      bds.console("scriptevent probe:overwrite run");
      const result = await bds.waitForLog(l => /OVERWRITE_(RESULT|ERROR)/.test(l), 60_000, "sign overwrite");
      expect(result).not.toContain("OVERWRITE_ERROR");
      expect(JSON.parse(result.split("OVERWRITE_RESULT ")[1]!)).toEqual({text: kept, clicks: kept});
    } finally { await bds.stop(); }
  } finally { rmSync(dir, {recursive: true, force: true}); }
}, 180_000);
