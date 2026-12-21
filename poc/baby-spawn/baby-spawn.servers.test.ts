import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, jsonLines, paths } from "@je2be/bridge";
import { bedrockEntityType, UNSUMMONABLE } from "@je2be/core";

// #1029. JE2BE_BABY_RECORD=1 runs the measurement and rewrites the recorded rates; JE2BE_BABY_RECORD=check only compares which
// types have babies. Skipped otherwise: the scenario datapack/entity-age covers what the product does with the result.
const here = dirname(fileURLToPath(import.meta.url));
const record = process.env.JE2BE_BABY_RECORD === "1", measure = it.skipIf(!process.env.JE2BE_BABY_RECORD);
const javaCount = 200, bedrockCount = 200;
/** Not a mob, or one that breaks the measurement around it. */
const skipped = new Set(["player", "ender_dragon", "wither", "lightning_bolt"].map(id => `minecraft:${id}`));

interface JavaRow { plain: { babies: number; total: number }; nbt: { babies: number; total: number } }

measure("counts the babies Java summons", async () => {
  const ids = Object.keys(JSON.parse(readFileSync(join(dirname(paths.blocksReport), "registries.json"), "utf8"))["minecraft:entity_type"].entries).filter(id => !skipped.has(id)).sort();
  const pack = mkdtempSync(join(tmpdir(), "je2be-baby-java-"));
  try {
    const put = (path: string, text: string) => { mkdirSync(dirname(join(pack, path)), { recursive: true }); writeFileSync(join(pack, path), text); };
    put("pack.mcmeta", JSON.stringify({ pack: { description: "#1029", min_format: 121, max_format: 121 } }));
    put("data/probe/predicate/baby.json", JSON.stringify({ type: "minecraft:entity_properties", entity: "this", predicate: { "minecraft:flags": { is_baby: true } } }));
    for (const id of ids) for (const [how, nbt] of [["plain", ""], ["nbt", " {NoAI:1b}"]] as const) {
      put(`data/probe/function/${id.slice(10)}_${how}.mcfunction`, [
        "scoreboard players set #babies n 0", "scoreboard players set #total n 0",
        // Spread out: hundreds of mobs in one place push each other until the watchdog stops the server.
        ...Array.from({ length: javaCount }, (_, i) => `summon ${id} ${(i % 15) * 2 + 1.5} 100 ${Math.floor(i / 15) * 2 + 1.5}${nbt}`),
        `execute as @e[type=${id}] run scoreboard players add #total n 1`,
        `execute as @e[type=${id}] if predicate probe:baby run scoreboard players add #babies n 1`,
      ].join("\n"));
    }
    const java = await JavaServer.start({ datapacks: [pack], forceload: [0, 0, 31, 31] });
    const rows: Record<string, JavaRow> = {};
    try {
      for (const command of ["scoreboard objectives add n dummy", "gamerule spawn_mobs false", "gamerule mob_drops false", "difficulty hard", "tick freeze"]) await java.exec(command);
      const score = async (name: string) => Number(/has (-?\d+)/.exec(await java.exec(`scoreboard players get ${name} n`))![1]);
      const run = async (id: string, how: string) => {
        await java.exec(`function probe:${id.slice(10)}_${how}`);
        const row = { babies: await score("#babies"), total: await score("#total") };
        for (const command of ["kill @e", "tick step 25"]) await java.exec(command);
        for (let left = 1; left;) {
          await new Promise(resolve => setTimeout(resolve, 50));
          left = Number(/count: (\d+)/i.exec(await java.exec("execute if entity @e"))?.[1] ?? 0);
          if (left) for (const command of ["kill @e", "tick step 25"]) await java.exec(command);
        }
        return row;
      };
      for (const id of ids) {
        const row = { plain: await run(id, "plain"), nbt: await run(id, "nbt") };
        // `is_baby` passes for everything that is not a living entity.
        const living = row.plain.babies < row.plain.total && row.nbt.babies < row.nbt.total;
        if (living && (row.plain.babies || row.nbt.babies || id in ages)) rows[id] = row;
      }
    } finally { await java.stop(); }
    const file = join(here, "java.json");
    if (record) writeFileSync(file, "{\n" + Object.entries(rows).map(([id, row]) => `${JSON.stringify(id)}: ${JSON.stringify(row)}`).join(",\n") + "\n}\n");
    const recorded = JSON.parse(readFileSync(file, "utf8")) as Record<string, JavaRow>;
    const babies = (all: Record<string, JavaRow>, how: keyof JavaRow) => Object.keys(all).filter(id => all[id]![how].babies);
    expect(babies(rows, "plain")).toEqual(babies(recorded, "plain"));
    expect(babies(rows, "nbt")).toEqual(babies(recorded, "nbt"));
  } finally { rmSync(pack, { recursive: true, force: true }); }
}, 600_000);

const ages = JSON.parse(readFileSync(join(here, "../entity-age/java-types.json"), "utf8")) as Record<string, string>;

measure("counts the babies Bedrock spawns and grows them up", async () => {
  const ids = Object.keys(JSON.parse(readFileSync(join(dirname(paths.blocksReport), "registries.json"), "utf8"))["minecraft:entity_type"].entries).filter(id => !skipped.has(id) && !UNSUMMONABLE.has(id));
  const types = [...new Set(ids.map(id => bedrockEntityType(id)?.replace(/^minecraft:/, "")).filter((id): id is string => !!id && !id.includes(":")))].sort();
  const pack = mkdtempSync(join(tmpdir(), "je2be-baby-"));
  try {
    cpSync(join(here, "pack"), pack, { recursive: true });
    await build({ entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/server"], define: { TYPES: JSON.stringify(types), COUNT: String(bedrockCount) } });
    const bds = await BedrockServer.start({ behaviorPacks: [pack], betaApis: true, tickingArea: [0, 0, 31, 31] });
    try {
      bds.console("difficulty hard");
      bds.console("gamerule domobspawning false");
      bds.console("scriptevent probe:baby");
      await bds.waitForLog(line => line.includes("BABY_DONE") || line.includes("BABY_ERROR"), 500_000, "baby");
    } finally { await bds.stop(); }
    expect(bds.log.filter(line => line.includes("BABY_ERROR"))).toEqual([]);
    const rows = jsonLines<Record<string, any>>(bds.log, "BABY_ROW");
    const file = join(here, "bedrock.json");
    if (record) writeFileSync(file, "[\n" + rows.map(row => JSON.stringify(row)).join(",\n") + "\n]\n");
    // `as_adult` leaves the zombies babies.
    for (const row of rows) if (row.grow) expect(row.grow.left, row.type).toBe(row.grow.event === "minecraft:as_adult" ? row.script.babies : 0);
    // The rarest rates are near 5%: 200 tries miss all babies about once in 30,000.
    const having = (all: typeof rows) => all.filter(row => row.script.babies || row.command.babies).map(row => row.type);
    expect(having(rows)).toEqual(having(JSON.parse(readFileSync(file, "utf8"))));
  } finally { rmSync(pack, { recursive: true, force: true }); }
}, 600_000);
