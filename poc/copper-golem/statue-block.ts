// #1292: whether a Java copper golem that is stopped right after it takes the paper turns into a statue,
// by where it stands. Usage: node poc/copper-golem/statue-block.ts [golems]. Writes results.statue-block.json.
// Each golem takes the paper from the chest the java.servers.test.ts statue step uses, gets NoAI and
// weather_state "oxidized", and is watched for up to 3,000 ticks.
import { writeFileSync } from "node:fs";
import { JavaServer } from "@je2be/bridge";

const count = Number(process.argv[2] ?? 30);
if (!Number.isInteger(count) || count < 1) throw Error("usage: statue-block.ts [golems]");
const golem = "@e[tag=golem,limit=1]";
const held = `if data entity @s equipment.mainhand.components."minecraft:custom_data"{id:"note"}`;
const paper = `{Slot:0b,id:"minecraft:paper",count:1,components:{"minecraft:custom_data":{id:"note"}}}`;

const java = await JavaServer.startCarpet({});
const golems: {y: string, block: string, statue: boolean, ticks: number}[] = [];
try {
  const run = (command: string) => java.exec(command);
  const passes = async (command: string) => /^Test passed/.test(await run(`execute ${command}`));
  const until = async (what: string, test: () => Promise<boolean>) => {
    const end = Date.now() + 60_000;
    while (!await test()) { if (Date.now() > end) throw Error("timeout: " + what); await new Promise(r => setTimeout(r, 50)); }
  };
  await run("forceload add 0 0 31 31");
  await run("gamerule random_tick_speed 0");
  await run("gamerule spawn_mobs false");
  await run("kill @e[type=!player]");
  for (let i = 0; i < count; i++) {
    await run("kill @e[tag=golem]"); await run("kill @e[type=item]");
    await run("fill 2 -60 6 22 -57 10 barrier"); await run("fill 3 -60 7 21 -58 9 air");
    await run(`setblock 3 -60 8 waxed_copper_chest[facing=east]{Items:[${paper}]}`);
    await run("setblock 20 -60 8 chest[facing=west]");
    await run("summon copper_golem 5.5 -60 8.5 {Tags:[golem],Invulnerable:true}");
    await until("pickup", () => passes(`as ${golem} ${held}`));
    await run(`data modify entity ${golem} NoAI set value true`);
    const y = (await run(`data get entity ${golem} Pos[1]`)).replace(/^.*? data: /, "");
    const block = await passes(`at ${golem} if block ~ ~ ~ air`) ? "air" : await passes(`at ${golem} if block ~ ~ ~ waxed_copper_chest`) ? "waxed_copper_chest" : "other";
    await run("setblock 20 -60 8 air");
    await run(`data modify entity ${golem} weather_state set value "oxidized"`);
    let ticks = 0;
    for (; ticks < 3000 && await passes(`if entity ${golem}`); ticks += 100) {
      await run("tick sprint 100");
      await until("sprint", async () => !/sprinting/i.test(await run("tick query")));
    }
    golems.push({y, block, statue: !await passes(`if entity ${golem}`), ticks});
    console.log(i, JSON.stringify(golems.at(-1)));
  }
} finally {
  await java.stop();
}
const summary: Record<string, {golems: number, statues: number, maxTicks: number}> = {};
for (const g of golems) {
  const row = summary[g.block] ??= {golems: 0, statues: 0, maxTicks: 0};
  row.golems++; if (g.statue) row.statues++;
  row.maxTicks = Math.max(row.maxTicks, g.ticks);
}
writeFileSync(new URL("results.statue-block.json", import.meta.url), JSON.stringify({summary, golems}, null, 2) + "\n");
