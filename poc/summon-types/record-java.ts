import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JavaServer } from "@je2be/bridge";

// #964: node poc/summon-types/record-java.ts writes results.java.json. The scenario datapack/summon-types repeats the comparison.
const file = join(dirname(fileURLToPath(import.meta.url)), "results.java.json");
const read = (reply: string) => /following entity data: (.*)/s.exec(reply)?.[1] ?? null;

const java = await JavaServer.start({}), rows: Record<string, unknown> = {};
try {
  for (const command of ["tick rate 1000", "tick freeze", "forceload add 0 0 63 63", "gamerule spawn_mobs false", "fill 0 -60 0 63 -60 63 stone", 'summon area_effect_cloud 60 0 60 {Tags:["clock"]}']) await java.exec(command);
  const follow = async (cases: Record<string, string>, fields: string[], samples: number[]) => {
    for (const [name, line] of Object.entries(cases)) await java.exec(line);
    let last = 0, start = 0;
    const out: Record<string, Record<number, unknown>> = Object.fromEntries(Object.keys(cases).map(name => [name, {}]));
    for (const at of samples) {
      if (at > last) await java.exec(`tick step ${at - last}`);
      // A cloud that never ends counts the finished steps.
      for (let again = Date.now() + 2000, deadline = again + 18_000;;) {
        const now = Number(read(await java.exec("data get entity @e[tag=clock,limit=1] Age")));
        if (at === 0) start = now;
        if (now === start + at) break;
        // A step that arrives while the last one ends is lost.
        if (at && now < start + at && Date.now() > again) { await java.exec(`tick step ${start + at - now}`); again = Date.now() + 2000; }
        if (Date.now() > deadline) throw Error(`the clock is at ${now}, not ${start + at}`);
        await new Promise(resolve => setTimeout(resolve, 2));
      }
      last = at;
      for (const name of Object.keys(cases)) {
        const values = [];
        for (const field of fields) values.push(read(await java.exec(`data get entity @e[tag=${name},limit=1] ${field}`)));
        out[name]![at] = values.every(value => value === null) ? null : values;
      }
    }
    Object.assign(rows, out);
  };
  const cloud = (name: string, x: number, rest: string) => `summon area_effect_cloud ${x} -59 8 {Tags:["${name}"]${rest}}`;
  const effect = `potion_contents:{custom_effects:[{id:"minecraft:levitation",amplifier:3,duration:7,show_particles:0b}]}`;
  await follow({ plain: cloud("plain", 4, ""), aged: cloud("aged", 12, ",Duration:6,Age:4"), one: cloud("one", 20, ",Duration:1"), ten: cloud("ten", 28, ",Duration:10,Radius:1f"), nowait: cloud("nowait", 36, ",Duration:10,WaitTime:0"),
  }, ["Age", "Duration", "WaitTime", "Radius"], [0, 1, 2, 3, 9, 10, 11, 12, 20, 21, 22, 25, 26, 27, 29, 30, 31, 32, 200]);
  await follow({
    hit_ten: `summon pig 28 -59 24 {Tags:["hit_ten"],NoAI:1b}`, hit_aged: `summon pig 12 -59 24 {Tags:["hit_aged"],NoAI:1b}`, hit_nowait: `summon pig 44 -59 24 {Tags:["hit_nowait"],NoAI:1b}`,
    c1: `summon area_effect_cloud 28 -59 24 {Tags:["c1"],Duration:10,Radius:1f,${effect}}`, c2: `summon area_effect_cloud 12 -59 24 {Tags:["c2"],Duration:6,Age:4,${effect}}`,
    c3: `summon area_effect_cloud 44 -59 24 {Tags:["c3"],Duration:40,WaitTime:0,${effect}}`,
  }, ["active_effects", "Radius"], [0, 1, 2, 3, 4, 5, 6, 7, 10, 14, 15, 16, 17, 18, 20, 21, 22, 23, 24, 25, 26, 27, 30, 35, 40, 41]);
  await follow({
    trident: `summon trident 4.5 -50 40.5 {Tags:["trident"],Motion:[0.5d,0.25d,0d]}`, bullet: `summon shulker_bullet 4.5 -50 44.5 {Tags:["bullet"],Motion:[0.5d,0.25d,0d]}`,
    hover: `summon shulker_bullet 4.5 -50 48.5 {Tags:["hover"],NoGravity:1b,Motion:[0.2d,0d,0d]}`, item: `summon item 4.5 -50 52.5 {Tags:["item"],Item:{id:"stick"},Motion:[0.2d,0d,0d]}`,
    hover_item: `summon item 4.5 -50 56.5 {Tags:["hover_item"],NoGravity:1b,Item:{id:"stick"},Motion:[0.2d,0d,0d]}`, still: `summon item 4.5 -50 60.5 {Tags:["still"],Item:{id:"stick"}}`,
    bare: `summon item 12.5 -50 60.5 {Tags:["bare"]}`, boat: `summon oak_boat 20.5 -50 60.5 {Tags:["boat"],Rotation:[180f,0f]}`,
  }, ["Pos", "Motion", "Age", "PickupDelay"], [0, 1, 2, 5, 10, 20, 40, 100]);
  rows.painting = await java.exec(`summon painting 40.5 -50 40.5 {Tags:["art"],facing:0b,variant:"minecraft:wanderer"}`);
  rows["painting data"] = read(await java.exec("data get entity @e[tag=art,limit=1]"));
  await java.exec("fill 50 -52 39 54 -48 39 stone");
  for (const [tag, x, variant] of [["odd", "50.5", "kebab"], ["even", "52.5", "pool"], ["whole", "54.0", "wanderer"]]) {
    await java.exec(`summon painting ${x} -50 40.5 {Tags:["${tag}"],facing:0b,variant:"minecraft:${variant}"}`);
    rows["painting " + tag] = read(await java.exec(`data get entity @e[tag=${tag},limit=1]`));
  }
  await java.exec(`summon painting 53.00 -48.00 40.03 {Tags:["tile"],facing:0b,variant:"minecraft:kebab",block_pos:[I;50,-52,40],TileX:50,TileY:-52,TileZ:40,Rotation:[90f,0f],Motion:[0d,0d,0d]}`);
  rows["painting tile"] = read(await java.exec("data get entity @e[tag=tile,limit=1]"));
  rows["painting default"] = await java.exec(`summon painting 51.5 -48.5 40.5 {Tags:["default"]}`);
  rows["painting default data"] = read(await java.exec("data get entity @e[tag=default,limit=1]"));
  const age = async () => Number(read(await java.exec("data get entity @e[tag=clock,limit=1] Age")));
  const end = await age() + 210;
  await java.exec("tick step 210");
  for (const deadline = Date.now() + 20_000; await age() < end;) {
    if (Date.now() > deadline) throw Error("the painting ticks did not finish");
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  for (const tag of ["art", "odd", "even", "whole", "tile", "default"]) rows["painting left " + tag] = read(await java.exec(`data get entity @e[tag=${tag},limit=1] Pos`));
} finally { await java.stop(); }
const text = JSON.stringify(rows, null, 1).replace(/UUID: \[I;[^\]]*\]/g, "UUID: *") + "\n";
writeFileSync(file, text);
