import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { setupJavaGrammar } from "@je2be/converter";
import { nbtToPlain, parseSnbt } from "@je2be/core";
import { JavaServer } from "./java.ts";
import { advancements, lootTables, predicates } from "./loose-json/cases.ts";
import { joinIdlePlayer } from "./loose-json/player.ts";

/** The versions before 1.20.4 are not in the catalog yet (#1670). Values from the official manifest. */
const sources = [
  { version: "1.20", protocol: 763, sha1: "15c777e2cfe0556eef19aab534b186c0c6f277e1" },
  { version: "1.20.1", protocol: 763, sha1: "84194a2f286ef7c14ed7ce0090dba59902951553" },
  { version: "1.20.2", protocol: 764, sha1: "5b868151bd02b41319f54c8d4061b8cae84e665c" },
  { version: "1.20.3", protocol: 765, sha1: "4fb536bfd4a83d61cdbaf684b8d311e66e7d4c49" },
];
const golden = new URL("./loose-json/java.json", import.meta.url);
const chest = "3 -60 3", zombie = "@e[tag=probe,limit=1]", player = "Idle";

function put(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
}

/** Evaluates every file in one command: RCON answers one command per tick. */
const probe = [
  ...Object.keys(predicates).map(id => `execute as ${zombie} at @s store success storage probe:out ${id} byte 1 if predicate probe:${id}`),
  ...Object.keys(lootTables).flatMap(id => [
    `data modify block ${chest} Items set value []`,
    `loot replace block ${chest} container.0 1 loot probe:${id}`,
    `data modify storage probe:out ${id} set from block ${chest} Items[0]`,
  ]),
].join("\n");

/** What each file does, or `not loaded`. */
async function measure(java: JavaServer, protocol: number) {
  const run = async (command: string) => (await java.exec(command)).trim();
  const loaded = (id: string) => !java.log.some(line => new RegExp(`(?:Couldn't parse element \\w+:|Parsing error loading custom advancement )probe:${id}\\b`).test(line));
  const record = async (files: Record<string, unknown>, read: (id: string) => Promise<unknown>) => {
    const outcomes: Record<string, unknown> = {};
    for (const id of Object.keys(files)) outcomes[id] = loaded(id) ? await read(id) : "not loaded";
    return outcomes;
  };
  for (const command of [
    "scoreboard objectives add probe dummy", "gamerule randomTickSpeed 0", `setblock ${chest} minecraft:chest`,
    "setblock 8 -61 8 minecraft:farmland[moisture=7]", "setblock 9 -60 8 minecraft:oak_fence_gate[open=false]",
    'summon minecraft:zombie 8.5 -60 8.5 {NoAI:1b,Silent:1b,PersistenceRequired:1b,Invulnerable:1b,Tags:["probe"],ArmorItems:[{},{},{},{id:"minecraft:stone_button",Count:1b}]}',
    `scoreboard players set ${zombie} probe 3`,
  ]) await run(command);

  await run("function probe:probe");
  const results = nbtToPlain(parseSnbt((await run("data get storage probe:out")).replace(/^.*?contents: /, ""))) as Record<string, unknown>;
  const observed = {
    predicates: await record(predicates, async id => results[id] === 1),
    lootTables: await record(lootTables, async id => results[id]),
    advancements: {} as Record<string, unknown>,
  };

  const port = Number(/^server-port=(\d+)$/m.exec(readFileSync(join(dirname(java.worldDirectory), "server.properties"), "utf8"))![1]);
  const socket = await joinIdlePlayer(port, protocol, player);
  try {
    await expect.poll(() => run(`execute if entity ${player}`), { timeout: 10_000 }).toMatch(/^Test passed/);
    observed.advancements = await record(advancements, async id => {
      const done = async () => (await run(`execute if entity @a[name=${player},advancements={probe:${id}=true}]`)).startsWith("Test passed");
      const states = { start: await done(), a: false, both: false, revoked: false };
      await run(`advancement grant ${player} only probe:${id} a`);
      states.a = await done();
      await run(`advancement grant ${player} only probe:${id} b`);
      states.both = await done();
      await run(`advancement revoke ${player} only probe:${id} a`);
      states.revoked = await done();
      return states;
    });
    // The player was there to the end.
    expect(await run(`execute if entity ${player}`)).toMatch(/^Test passed/);
  } finally {
    socket.destroy();
  }
  return observed;
}

for (const { version, protocol, sha1 } of sources) {
  it(`reads values of another type on Java ${version} (#1682)`, async () => {
    const { java: runtime, serverDirectory } = await setupJavaGrammar({ version, sha1, functionDirectory: "functions", url: `https://piston-data.mojang.com/v1/objects/${sha1}/server.jar` });
    const root = mkdtempSync(join(tmpdir(), "je2be-loose-json-")), pack = join(root, "probe");
    let java: JavaServer | undefined;
    try {
      put(join(pack, "pack.mcmeta"), { pack: { description: "probe", pack_format: 15 } });
      put(join(pack, "data/probe/functions/probe.mcfunction"), probe);
      for (const [directory, files] of [["predicates", predicates], ["loot_tables", lootTables], ["advancements", advancements]] as const) {
        for (const [id, value] of Object.entries(files)) put(join(pack, "data/probe", directory, `${id}.json`), value);
      }
      java = await JavaServer.start({
        runtime: { java: runtime, serverDirectory }, datapacks: [pack], forceload: [0, 0, 15, 15], initialEnabledPacks: ["vanilla", "file/probe"],
      });
      const observed = await measure(java, protocol);
      const all = existsSync(golden) ? JSON.parse(readFileSync(golden, "utf8")) as Record<string, unknown> : {};
      if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, JSON.stringify({ ...all, [version]: observed }, null, 1) + "\n");
      else expect(observed).toEqual(all[version]);
    } finally {
      await java?.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
