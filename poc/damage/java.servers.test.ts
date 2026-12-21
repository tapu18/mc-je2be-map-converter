import { readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { JavaServer } from "@je2be/bridge";
import { expect, it } from "vitest";
import { createDataPack } from "../../packages/bridge/src/poc-kit.ts";

const resultsFile = fileURLToPath(new URL("./results.java.json", import.meta.url));
const types = `arrow bad_respawn_point cactus campfire cramming dragon_breath drown dry_out ender_pearl explosion fall falling_anvil falling_block
falling_stalactite fireball fireworks fly_into_wall freeze generic generic_kill hot_floor in_fire in_wall indirect_magic lava lightning_bolt mace_smash
magic mob_attack mob_attack_no_aggro mob_projectile on_fire out_of_world outside_border player_attack player_explosion sonic_boom spear spit stalagmite
starve sting sulfur_cube_hot sweet_berry_bush thorns thrown trident unattributed_fireball wind_charge wither wither_skull`.split(/\s+/);

const item = (id: string) => `{id:"minecraft:${id}",count:1}`;
const diamond = `equipment:{head:${item("diamond_helmet")},chest:${item("diamond_chestplate")},legs:${item("diamond_leggings")},feet:${item("diamond_boots")}}`;
/** Husk NBT of each case, and the amounts dealt one after another in the same tick. */
const cases: Record<string, {nbt: string; amounts: number[]}> = {
  plain: {nbt: "", amounts: [10]}, armored: {nbt: diamond, amounts: [10]},
  resistance2: {nbt: 'active_effects:[{id:"resistance",amplifier:1b,duration:2000}]', amounts: [10]},
  absorption4: {nbt: 'active_effects:[{id:"absorption",amplifier:0b,duration:2000}],AbsorptionAmount:4f,attributes:[{id:"max_absorption",base:4d}]', amounts: [10]},
  fireResistance: {nbt: 'active_effects:[{id:"fire_resistance",amplifier:0b,duration:2000}]', amounts: [10]},
  resistance5: {nbt: 'active_effects:[{id:"resistance",amplifier:4b,duration:2000}]', amounts: [10]},
  cooldown: {nbt: "", amounts: [2, 2, 5]}, invulnerable: {nbt: "Invulnerable:1b", amounts: [10]},
};
/** Runs `damage` and stores its result (-1 when it fails) and the lost health times 1000. */
const hit = (path: string, target: string, damage: string) => [
  `execute store result storage p:tmp before int 1000 run data get entity ${target} Health 1`,
  `data modify storage p:out ${path} set value {}`,
  `execute store result score #b p run data get entity ${target} Health 1000`,
  `scoreboard players set #r p -1`,
  `execute store success score #s p run damage ${target} ${damage}`,
  `execute if score #s p matches 1 run scoreboard players set #r p 1`,
  `execute store result score #a p run data get entity ${target} Health 1000`,
  `scoreboard players operation #b p -= #a p`,
  `execute store result storage p:out ${path}.lost int 1 run scoreboard players get #b p`,
  `execute store result storage p:out ${path}.result int 1 run scoreboard players get #r p`,
].slice(1);

it("records damage on Java (#962)", async () => {
  const pack = createDataPack();
  rmSync(join(pack, "manifest.json"));
  const functions: Record<string, string[]> = {};
  functions.spawn = types.flatMap((type, x) => Object.entries(cases).map(([name, {nbt}], z) =>
    `summon husk ${x + 0.5} -60 ${z + 20.5} {NoAI:1b,Silent:1b,PersistenceRequired:1b,Tags:["${type}.${name}"]${nbt && "," + nbt}}`));
  functions.hit = types.flatMap(type => Object.entries(cases).flatMap(([name, {amounts}]) =>
    amounts.flatMap((amount, index) => hit(`mobs.${type}.${name}${index || ""}`, `@e[tag=${type}.${name},limit=1]`, `${amount} ${type}`))));
  // Players: each type, by nobody and by a cow, for each difficulty.
  const players = ["P0", "P1", "P2", "P3", "P4", "P5", "P6"];
  const scaled = ["generic", "mob_attack", "explosion", "sonic_boom", "out_of_world", "magic", "player_attack"];
  for (const level of ["peaceful", "easy", "normal", "hard"]) for (const by of ["", "by"]) {
    functions[`difficulty_${level}${by}`] = scaled.flatMap((type, index) =>
      hit(`difficulty.${level}.${type}${by && "_by"}`, players[index]!, `6 ${type}${by && " by @e[tag=attacker,limit=1]"}`));
  }
  functions.players = [
    ...hit("players.zero", "P0", "0 generic"), ...hit("players.small", "P1", "0.001 mob_attack by P2"), ...hit("players.byPlayer", "P3", "6 mob_attack by P2"),
    ...hit("players.byPlayerExplosion", "P4", "6 explosion by P2"), ...hit("players.fromPlayer", "P5", "6 arrow by @e[tag=attacker,limit=1] from P2"),
    // Knockback from an entity and from a position, 3 blocks to +x.
    "execute at P6 run summon marker ~3 ~ ~ {Tags:[\"src\"]}", "damage P6 1 mob_attack by @e[tag=src,limit=1]",
    ...[0, 1, 2].map(axis => `execute store result storage p:out players.knockback.by${axis} int 1 run data get entity P6 Motion[${axis}] 1000`),
    "kill @e[tag=src]", "execute at P2 run damage P2 1 mob_attack at ~3 ~ ~",
    ...[0, 1, 2].map(axis => `execute store result storage p:out players.knockback.at${axis} int 1 run data get entity P2 Motion[${axis}] 1000`),
  ];
  functions.rules = ["fall", "in_fire", "drown", "freeze"].flatMap((type, index) => hit(`players.rules.${type}`, players[index]!, `1 ${type}`));
  // Ten ticks after a hit the full amount counts again, and five hits of 1 destroy an item.
  functions.recovery_spawn = [8, 9, 10, 11].map((wait, x) => `summon husk ${x + 0.5} -60 48.5 {NoAI:1b,Tags:["w${wait}"]}`);
  functions.recovery_hit = [8, 9, 10, 11].map(wait => `damage @e[tag=w${wait},limit=1] 2 mob_attack`);
  for (const wait of [8, 9, 10, 11]) functions[`recovery_${wait}`] = hit(`recovery.w${wait}`, `@e[tag=w${wait},limit=1]`, "2 mob_attack");
  functions.items = ["0.001 generic", "1 generic"].flatMap((damage, x) => [
    `summon item ${x * 4 + 2.5} -40 58.5 {NoGravity:1b,Item:{id:"stone",count:1},Tags:["i${x}"]}`,
    ...[1, 2, 3, 4, 5].flatMap(n => [`damage @e[tag=i${x},limit=1] ${damage}`, `execute store success storage p:out items."${damage}".after${n} byte 1 if entity @e[tag=i${x}]`]),
  ]);
  const modes = ["creative", "spectator", "adventure"];
  functions.modes = modes.flatMap((mode, index) => ["mob_attack", "out_of_world", "generic_kill"].flatMap(type => hit(`modes.${mode}.${type}`, players[index]!, `${type === "mob_attack" ? 2 : 3 + ["out_of_world", "generic_kill"].indexOf(type)} ${type}`)));
  // Other entities: whether damage succeeds and whether they stay.
  const others: Record<string, string> = {
    armor_stand: "armor_stand", item: `item ~ ~ ~ {Item:${item("stone")}}`, item_frame: "item_frame ~ ~ ~ {Fixed:0b,Facing:1b}", marker: "marker", interaction: "interaction",
    block_display: "block_display", end_crystal: "end_crystal", oak_boat: "oak_boat", minecart: "minecart", arrow: "arrow", experience_orb: "experience_orb", tnt: "tnt", falling_block: "falling_block ~ ~ ~ {Time:1,DropItem:0b}",
  };
  const otherDamage = ["0 generic", "1 generic", "1 player_attack", "1 mob_attack", "1 explosion", "1 out_of_world", "1 arrow", "1 on_fire", "100 generic"];
  functions.others = Object.entries(others).flatMap(([name, summon], z) => otherDamage.flatMap((damage, x) => {
    const [type, position = "~ ~ ~", ...rest] = [summon.split(" ")[0]!, summon.includes("~") ? "~ ~ ~" : undefined, summon.split("~ ~ ~")[1]?.trim() ?? "{}"];
    const extra = rest.join("").replace(/^\{/, "").replace(/\}$/, "");
    const path = `others.${name}."${damage}"`;
    return [
      `execute positioned ${x * 4 + 2.5} -50 ${z * 4 + 2.5} run summon ${type} ${position} {NoGravity:1b,Tags:["o","o${z}_${x}"]${extra && "," + extra}}`,
      `scoreboard players set #r p -1`,
      `execute store success score #s p run damage @e[tag=o${z}_${x},limit=1] ${damage}`,
      `execute if score #s p matches 1 run scoreboard players set #r p 1`,
      `data modify storage p:out ${path} set value {}`,
      `execute store result storage p:out ${path}.result int 1 run scoreboard players get #r p`,
      `execute store success storage p:out ${path}.stays byte 1 if entity @e[tag=o${z}_${x}]`,
    ];
  }));
  // Knockback: velocity just after the hit, from an attacker 3 blocks to +x.
  functions.kb_spawn = types.map((type, x) => `summon husk ${x + 0.5} -60 40.5 {NoAI:1b,Tags:["kb","kb.${type}"]}`);
  functions.kb = types.flatMap(type => [
    `execute at @e[tag=kb.${type}] run summon marker ~3 ~ ~ {Tags:["src"]}`,
    `damage @e[tag=kb.${type},limit=1] 1 ${type} by @e[tag=src,limit=1]`,
    ...[0, 1].map(axis => `execute store result storage p:out knockback.${type}.${axis ? "y" : "x"} int 1 run data get entity @e[tag=kb.${type},limit=1] Motion[${axis}] 1000`),
    "kill @e[tag=src]",
  ]);
  functions.fractions = [0, 0.001, 0.4, 0.5, 1.5, 2.5, 100].flatMap((amount, x) => [
    `summon husk ${x + 0.5} -60 44.5 {NoAI:1b,Tags:["f${x}"]}`, ...hit(`amounts."${amount}"`, `@e[tag=f${x},limit=1]`, `${amount}`),
  ]);
  writeFileSync(join(pack, "pack.mcmeta"), JSON.stringify({pack: {description: "", min_format: 121, max_format: 121}}));
  mkdirSync(join(pack, "data/p/function"), {recursive: true});
  for (const [name, lines] of Object.entries(functions)) writeFileSync(join(pack, `data/p/function/${name}.mcfunction`), lines.join("\n"));
  const java = await JavaServer.startCarpet({datapacks: [pack]});
  try {
    const step = async (count: number) => {
      const time = async () => Number(/is (\d+)/.exec(await java.exec("time query gametime"))![1]);
      const start = await time();
      await java.exec(`tick step ${count}`);
      await expect.poll(time, {timeout: 30_000}).toBeGreaterThanOrEqual(start + count);
    };
    const run = async (name: string) => expect(await java.exec(`function p:${name}`), name).toMatch(/^(Running|Executed)/);
    for (const command of ["gamerule max_command_sequence_length 1000000", "scoreboard objectives add p dummy", "gamerule natural_health_regeneration false", "gamerule spawn_mobs false"]) await java.exec(command);
    for (const [index, name] of players.entries()) await java.spawnFakePlayer(name, [5.5 + index * 3, -60, 5.5]);
    await java.exec('summon cow 10 -60 12 {NoAI:1b,Invulnerable:1b,Tags:["attacker"]}');
    await java.exec("gamemode survival @a");
    await java.exec("tick freeze");
    await java.exec("tick rate 200");
    await run("spawn"); await run("kb_spawn");
    await step(80);
    await run("hit"); await run("kb"); await run("others"); await run("fractions"); await run("items");
    await run("recovery_spawn");
    await step(5);
    await run("recovery_hit");
    await step(8);
    for (const wait of [8, 9, 10, 11]) { await run(`recovery_${wait}`); await step(1); }
    const heal = async () => { await step(25); await java.exec("effect give @a instant_health 1 10"); await step(2); await java.exec("effect clear @a"); };
    for (const level of ["peaceful", "easy", "normal", "hard"]) for (const by of ["", "by"]) {
      await java.exec(`difficulty ${level}`);
      await heal();
      await run(`difficulty_${level}${by}`);
    }
    await java.exec("difficulty normal");
    await heal();
    await java.exec("difficulty hard");
    await run("players");
    await heal();
    for (const rule of ["fall_damage", "fire_damage", "drowning_damage", "freeze_damage"]) await java.exec(`gamerule ${rule} false`);
    await run("rules");
    for (const rule of ["fall_damage", "fire_damage", "drowning_damage", "freeze_damage"]) await java.exec(`gamerule ${rule} true`);
    await java.exec("difficulty normal");
    await heal();
    for (const [index, mode] of modes.entries()) await java.exec(`gamemode ${mode} ${players[index]}`);
    await run("modes");
    const results = (await java.dump({storage: true})).storage!["p:out"];
    if (process.env.JE2BE_RECORD) writeFileSync(resultsFile, JSON.stringify(results, null, 1) + "\n");
    expect(results).toEqual(JSON.parse(readFileSync(resultsFile, "utf8")));
  } finally {
    await java.stop();
    rmSync(pack, {recursive: true, force: true});
  }
}, 180_000);
