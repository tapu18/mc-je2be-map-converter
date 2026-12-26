import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import AdmZip from "adm-zip";
import { describe, expect, it } from "vitest";
import { javaGrammarSources, setupJavaGrammar, type JavaGrammarInstallation, type JavaGrammarSource } from "@je2be/converter";
import { advancements, blockTags, entityTypeTags, functionTags, itemModifiers, itemTags, lootTables, predicates, recipes, reloadFiles, type Files } from "./datapack-json-1-20/cases.ts";
import { overlayPacks } from "./datapack-json-1-20/packs.ts";
import { JavaServer } from "./java.ts";

/**
 * How Java 1.20 to 1.20.4 read the JSON of data packs (#1669). The versions before 1.20.4 are not in the
 * catalog yet (#1665, #1670), so their servers are named here. Values from the official manifest, read 2026-12-26.
 */
const release = (version: string, sha1: string): JavaGrammarSource => ({ version, sha1, functionDirectory: "functions", url: `https://piston-data.mojang.com/v1/objects/${sha1}/server.jar` });
const sources = [
  release("1.20", "15c777e2cfe0556eef19aab534b186c0c6f277e1"),
  release("1.20.1", "84194a2f286ef7c14ed7ce0090dba59902951553"),
  release("1.20.2", "5b868151bd02b41319f54c8d4061b8cae84e665c"),
  release("1.20.3", "4fb536bfd4a83d61cdbaf684b8d311e66e7d4c49"),
  javaGrammarSources().find(source => source.version === "1.20.4")!,
];

const directories: [directory: string, files: Files][] = [
  ["predicates", predicates], ["loot_tables", lootTables], ["item_modifiers", itemModifiers], ["recipes", recipes], ["advancements", advancements],
  ["tags/blocks", blockTags], ["tags/items", itemTags], ["tags/entity_types", entityTypeTags], ["tags/functions", functionTags],
];
const chest = "3 -60 3", zombie = "@e[tag=probe,limit=1]";

function put(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
}

function writePacks(root: string): string[] {
  const probe = join(root, "probe");
  put(join(probe, "pack.mcmeta"), { pack: { description: "probe", pack_format: 15 } });
  put(join(probe, "data/probe/functions/run.mcfunction"), "scoreboard players add #run probe 1\n");
  for (const [directory, files] of directories) for (const [id, value] of Object.entries(files)) put(join(probe, "data/probe", directory, `${id}.json`), value);
  return [probe, ...Object.entries(overlayPacks).map(([id, metadata]) => {
    put(join(root, id, "pack.mcmeta"), metadata);
    for (const [directory, value] of [["", 1], ["over/", 2], ["second/", 3]] as const) {
      put(join(root, id, `${directory}data/${id}/functions/which.mcfunction`), `scoreboard players set #which probe ${value}\n`);
    }
    return join(root, id);
  })];
}

/** The files that a load skipped, as `<directory>/<id>`. */
function skippedFiles(log: readonly string[], namespace: string): Set<string> {
  const directories: Record<string, string> = { recipe: "recipes", "custom advancement": "advancements" };
  const element = new RegExp(`Couldn't parse element (\\w+):${namespace}:([\\w/]+)`);
  const listed = new RegExp(`Parsing error loading (recipe|custom advancement) ${namespace}:([\\w/]+)`);
  const file = new RegExp(`Couldn't (?:parse data file|read tag list) \\S+ from ${namespace}:(\\S+)\\.json`);
  return new Set(log.flatMap(line => {
    const [, kind, id] = element.exec(line) ?? listed.exec(line) ?? [];
    return kind ? `${directories[kind] ?? kind}/${id}` : file.exec(line)?.[1] ?? [];
  }));
}

/** `not loaded`, or what the file does. */
type Outcomes = Record<string, Record<string, string>>;

async function measure(java: JavaServer) {
  const skipped = skippedFiles(java.log, "probe");
  const run = async (command: string) => (await java.exec(command)).trim();
  const score = async (holder: string) => Number(/has (-?\d+)/.exec(await run(`scoreboard players get ${holder} probe`))?.[1] ?? 0);
  for (const command of [
    "scoreboard objectives add probe dummy", "scoreboard players set #holder probe 7", 'data merge storage probe:data {a:"stored"}',
    "gamerule randomTickSpeed 0", "fill 0 -61 0 15 -61 15 minecraft:farmland[moisture=7]", `setblock ${chest} minecraft:chest`,
    'summon minecraft:zombie 8 -60 8 {NoAI:1b,Silent:1b,PersistenceRequired:1b,Invulnerable:1b,Tags:["probe"],HandItems:[{id:"minecraft:iron_sword",Count:1b,tag:{Damage:5}},{}],ArmorItems:[{},{},{},{id:"minecraft:stone_button",Count:1b}]}',
    `effect give ${zombie} minecraft:speed infinite 1`, `scoreboard players set ${zombie} probe 3`,
  ]) await run(command);
  await java.waitGameTicks(3);

  const outcomes: Outcomes = {};
  const record = async (kind: string, files: Files, read: (id: string) => Promise<string>) => {
    outcomes[kind] = {};
    for (const id of Object.keys(files)) outcomes[kind][id] = skipped.has(`${kind}/${id}`) ? "not loaded" : await read(id);
  };
  // A failed condition after `execute as` answers nothing, so the opposite tells it from an error.
  const test = async (condition: string) => {
    if ((await run(`execute as ${zombie} at @s if ${condition}`)).startsWith("Test passed")) return "true";
    return (await run(`execute as ${zombie} at @s unless ${condition}`)).startsWith("Test passed") ? "false" : "error";
  };
  const slot = async () => (await run(`data get block ${chest} Items`)).replace(/^.*?block data: /, "")
    // Drawn at random: only that there is one counts.
    .replace(/instrument: "[^"]+"/, "instrument: <any>").replace(/StoredEnchantments: \[[^\]]+\]/, "StoredEnchantments: <any>");
  await record("predicates", predicates, id => test(`predicate probe:${id}`));
  await record("loot_tables", lootTables, async id => {
    await run(`data modify block ${chest} Items set value []`);
    await run(`execute as ${zombie} at @s run loot replace block ${chest} container.0 1 loot probe:${id}`);
    return slot();
  });
  await record("item_modifiers", itemModifiers, async id => {
    await run(`item replace block ${chest} container.0 with minecraft:apple`);
    await run(`item modify block ${chest} container.0 probe:${id}`);
    return slot();
  });
  await record("recipes", recipes, async () => "loaded");
  await record("advancements", advancements, async () => "loaded");
  await record("tags/blocks", blockTags, id => test(`block ~ ~-1 ~ #probe:${id}`));
  await record("tags/entity_types", entityTypeTags, id => test(`entity @s[type=#probe:${id}]`));
  await record("tags/functions", functionTags, async id => {
    await run("scoreboard players set #run probe 0");
    await run(`function #probe:${id}`);
    return `runs ${await score("#run")}`;
  });

  /** Which copy of the function runs: 1 is the pack's own, 2 and 3 are in overlays, 0 is none. */
  const overlays: Record<string, number> = {};
  for (const id of Object.keys(overlayPacks)) {
    await run("scoreboard players set #which probe 0");
    await run(`function ${id}:which`);
    overlays[id] = await score("#which");
  }

  outcomes.reload = {};
  for (const [id, value] of Object.entries(reloadFiles)) {
    const file = join(java.worldDirectory, "datapacks/probe/data/probe", `${id}.json`), from = java.log.length;
    put(file, value);
    await run("reload");
    const lines = () => java.log.slice(from), deadline = Date.now() + 30_000;
    while (!lines().some(line => /Loaded \d+ advancements|Failed to execute reload/.test(line))) {
      if (Date.now() > deadline) throw new Error(`reload did not finish: ${id}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    outcomes.reload[id] = lines().some(line => line.includes("Failed to execute reload")) ? "reload fails"
      : skippedFiles(lines(), "probe").has(id) ? "not loaded" : "loaded";
    rmSync(file);
  }
  return { outcomes, overlays };
}

/** Write the game's own data of a version as a pack that replaces the data of the server it is put on. */
function writeVanilla(root: string, { version, serverDirectory }: JavaGrammarInstallation): { pack: string; files: number } {
  const inner = new AdmZip(join(serverDirectory, "server.jar")).getEntry(`META-INF/versions/${version}/server-${version}.jar`)!;
  const pack = join(root, "vanilla-old");
  let files = 0;
  put(join(pack, "pack.mcmeta"), { pack: { description: "old", pack_format: 15 } });
  for (const { entryName, getData } of new AdmZip(inner.getData()).getEntries().map(entry => ({ entryName: entry.entryName, getData: () => entry.getData() }))) {
    if (!/^data\/minecraft\/(?:advancements|loot_tables|recipes|tags)\/[\w/]+\.json$/.test(entryName)) continue;
    put(join(pack, entryName), getData().toString("utf8"));
    files++;
  }
  return { pack, files };
}

const golden = new URL("./datapack-json-1-20/java.json", import.meta.url);
function check(key: string, observed: unknown): void {
  const all = existsSync(golden) ? JSON.parse(readFileSync(golden, "utf8")) as Record<string, unknown> : {};
  if (process.env.JE2BE_RECORD === "1") {
    all[key] = observed;
    writeFileSync(golden, JSON.stringify(all, null, 1) + "\n");
  }
  expect(observed).toEqual(all[key]);
}

async function withServer<T>(source: JavaGrammarSource, packs: (root: string) => string[] | Promise<string[]>, read: (java: JavaServer) => Promise<T> | T): Promise<T> {
  const { java: runtime, serverDirectory } = await setupJavaGrammar(source);
  const root = mkdtempSync(join(tmpdir(), "je2be-datapack-json-"));
  let java: JavaServer | undefined;
  try {
    const datapacks = await packs(root);
    java = await JavaServer.start({
      runtime: { java: runtime, serverDirectory }, datapacks, forceload: [0, 0, 15, 15],
      initialEnabledPacks: ["vanilla", ...datapacks.map(path => `file/${path.slice(root.length + 1)}`)],
    });
    return await read(java);
  } finally {
    await java?.stop();
    rmSync(root, { recursive: true, force: true });
  }
}

describe("datapack JSON of Java 1.20 to 1.20.4 (#1669)", () => {
  for (const source of sources) {
    it(`reads the probe files on Java ${source.version}`, async () => {
      check(source.version, await withServer(source, writePacks, measure));
    });
  }

  it("reads the game's own files of 1.20.1 on Java 1.20.4", async () => {
    const old = await setupJavaGrammar(sources[1]!);
    let files = 0;
    const observed = await withServer(sources[4]!, root => {
      const written = writeVanilla(root, old);
      files = written.files;
      return [written.pack];
    }, java => ({
      files, skipped: [...skippedFiles(java.log, "minecraft")].sort(),
      tags: java.log.flatMap(line => /Couldn't load tag (\S+) as it is missing following references: (.*)/.exec(line)?.slice(1, 3).join(": ").replace(/ \(from [^)]*\)/g, "") ?? []).sort(),
    }));
    check("1.20.1 files on 1.20.4", observed);
  });
});
