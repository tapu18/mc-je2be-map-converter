import { writeFileSync } from "node:fs";
import { JavaServer } from "@je2be/bridge";
import { cases, place, ticks } from "./cases.ts";

// #1212: node poc/summon-falling/record-java.ts writes results.java.json.
const read = (reply: string) => /following entity data: (.*)/s.exec(reply)?.[1] ?? null;
const java = await JavaServer.start({}), rows: Record<string, unknown> = {};
try {
  for (const command of ["tick freeze", "forceload add 0 0 63 63", "gamerule spawn_mobs false", "fill 0 -60 0 63 -60 63 stone", 'summon area_effect_cloud 60 0 60 {Tags:["clock"]}']) await java.exec(command);
  const age = async () => Number(read(await java.exec("data get entity @e[tag=clock,limit=1] Age")));
  const step = async (count: number) => {
    const end = await age() + count, deadline = Date.now() + 10_000;
    await java.exec(`tick step ${count}`);
    while (await age() < end) { if (Date.now() > deadline) throw Error("the step did not finish"); await new Promise(resolve => setTimeout(resolve, 2)); }
  };
  const summon = (tag: string, x: number, y: number, z: number, block: string, nbt: string) => java.exec(`summon falling_block ${x}.5 ${y} ${z}.5 {Tags:["${tag}"],BlockState:${block}${nbt}}`);
  for (const [i, { name, block, states, y = -50, at, nbt, victim }] of cases.entries()) {
    const { x, z } = place(i);
    if (at) await java.exec(`setblock ${x} -59 ${z} ${at}`);
    if (victim) await java.exec(`summon iron_golem ${x}.5 -59 ${z}.5 {Tags:["v_${name}"],NoAI:1b}`);
    await summon(name, x, y, z, states ? `{id:"${block}",properties:${JSON.stringify(states)}}` : `"${block}"`, nbt ? "," + nbt : "");
  }
  // How 26.3 reads the block, and fireballs, which stand still until something moves them.
  for (const [name, block] of Object.entries({ string: '"minecraft:gravel"', id: '{id:"minecraft:gravel"}', Name: '{Name:"minecraft:gravel"}', unknown: '"minecraft:nothing"' })) {
    await summon("read", 60, 10, 60, block, "");
    rows["BlockState " + name] = read(await java.exec("data get entity @e[tag=read,limit=1] BlockState"));
    await java.exec("kill @e[tag=read]");
  }
  for (const [name, motion] of [["fire", ""], ["fire_moving", ",Motion:[0.1d,0d,0d]"]]) await java.exec(`summon fireball 4.5 -45 ${name === "fire" ? 40 : 50}.5 {Tags:["${name}"]${motion}}`);
  const path = Object.fromEntries([...cases.map(({ name }) => name), "fire", "fire_moving"].map(name => [name, [] as unknown[]]));
  for (let tick = 0; tick <= ticks; tick++) {
    for (const [name, list] of Object.entries(path)) {
      if (list.at(-1) === null) continue;
      const pos = read(await java.exec(`data get entity @e[tag=${name},limit=1] Pos`));
      list.push(pos && (name.startsWith("fire") ? pos : Number(pos.split(", ")[1]!.replace("d", ""))));
    }
    await step(1);
  }
  for (const [i, { name, victim }] of cases.entries()) {
    const { x, z } = place(i), blocks: string[] = [];
    for (const y of [-59, -58]) {
      let found = "other";
      for (const id of ["air", "redstone_block", "torch", "smooth_stone_slab", "white_carpet", "water", "snow", "short_grass", "pointed_dripstone"]) if (/passed/.test(await java.exec(`execute if block ${x} ${y} ${z} ${id}`))) found = id;
      blocks.push(found);
    }
    const drops = await java.exec(`execute positioned ${x}.5 -59 ${z}.5 as @e[type=item,distance=..2.4] run data get entity @s Item.id`);
    const health = victim ? /: (.*)f/.exec(await java.exec(`data get entity @e[tag=v_${name},limit=1] Health`))?.[1] : undefined;
    rows[name] = { gone: path[name]!.indexOf(null), last: path[name]!.at(path[name]!.at(-1) === null ? -2 : -1), blocks, drops: [...drops.matchAll(/data: "([^"]+)"/g)].map(match => match[1]), ...(health && { health: Number(health) }) };
  }
  rows.fire = path.fire!.at(-1);
  rows["fire data"] = read(await java.exec("data get entity @e[tag=fire,limit=1]"))?.replace(/UUID: \[I;[^\]]*\]/, "UUID: *");
  rows.fire_moving = path.fire_moving!.slice(0, 6);
  rows["fire kill"] = await java.exec("kill @e[tag=fire]");
  rows.free_path = path.free;
  // An anvil may chip where it lands, with or without somebody below. Which ones do is random, so only the blocks seen are kept.
  for (const [row, hits] of [["anvils on stone", false], ["anvils on golems", true]] as const) {
    const spots = Array.from({ length: 24 }, (_, i) => ({ x: 2 + 5 * (i % 12), z: 24 + 5 * Math.floor(i / 12) })), seen = new Set<string>();
    for (const { x, z } of spots) {
      if (hits) await java.exec(`summon iron_golem ${x}.5 -59 ${z}.5 {Tags:["anvil"],NoAI:1b}`);
      await summon("anvil", x, -50, z, '"anvil"', ",HurtEntities:1b,FallHurtAmount:1.5f,FallHurtMax:40");
    }
    await step(ticks);
    for (const { x, z } of spots) {
      for (const id of ["air", "anvil", "chipped_anvil", "damaged_anvil"]) if (/passed/.test(await java.exec(`execute if block ${x} -59 ${z} ${id}`))) seen.add(id);
      await java.exec(`setblock ${x} -59 ${z} air`);
    }
    await java.exec("kill @e[tag=anvil]");
    rows[row] = [...seen].sort();
  }
} finally { await java.stop(); }
writeFileSync(new URL("./results.java.json", import.meta.url), "{\n" + Object.entries(rows).map(([key, value]) => ` ${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(",\n") + "\n}\n");
