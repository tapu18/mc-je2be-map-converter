// #952: 書見台の開いたページ・飾り壺のルートテーブル・独自のルートテーブルが、変換後の BDS でどうなるか。
// JE2BE_SAVED_BLOCKS_RESULTS にファイル名を渡すと、書見台の比較器の結果を書き出す。
import { execFileSync } from "node:child_process";
import { globSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { bedrockContainerTables, collectWarnings, convertWorld, JavaWorld } from "@je2be/converter";
import { blockEntities, child, nbt, nbtToPlain, readNbt, rewriteRegion } from "@je2be/core";
import { waitBedrockTicks } from "../../packages/bridge/src/poc-kit.ts";
import { decompress } from "../../packages/converter/src/java-world.ts";
import { rewriteResources } from "../../packages/bridge/src/rewrite-resources.ts";
import { readSavedStructure } from "../../packages/bridge/src/saved-structure.ts";
import servers from "../../tools/servers.json" with { type: "json" };

type Plain = Record<string, unknown> & { x: number; y: number; z: number };
type Levels = Record<string, { java: number[]; bedrock: number[]; spread: number[] }>;
const y = -60;
/** 本のページ数。z = 4 × 行、x = 1 + 2 × ページ番号に書見台を置き、南に比較器と粉を並べる */
const books = [1, 2, 3, 4, 5, 9];
const corridor = "minecraft:pots/trial_chambers/corridor", custom = "probe:custom";
const oldPot = 13, oldSherds = ["flow_pottery_sherd", "brick", "guster_pottery_sherd", "scrape_pottery_sherd"].map(name => `minecraft:${name}`);
/** ルートテーブルを持つ容器。x と、BE に残る値。どれも下にホッパーを置いて中身を抜く */
const looted = [
  { x: 1, block: "decorated_pot", table: corridor, bedrock: "loot_tables/pots/trial_chambers/corridor.json", filled: true },
  { x: -3, block: "decorated_pot", table: corridor, bedrock: "loot_tables/pots/trial_chambers/corridor.json", filled: true },
  // 26.2 以前のチャンクの形（sherds がリスト）に、保存後に書き換える
  { x: oldPot, block: "decorated_pot", table: corridor, bedrock: "loot_tables/pots/trial_chambers/corridor.json", filled: true },
  { x: 5, block: "decorated_pot", table: custom, bedrock: undefined, filled: false },
  { x: 7, block: "chest", table: "minecraft:chests/simple_dungeon", bedrock: "loot_tables/chests/simple_dungeon.json", filled: true },
  { x: 9, block: "chest", table: custom, bedrock: "loot_tables/probe:custom.json", filled: false },
  { x: 11, block: "barrel", table: "minecraft:chests/village/village_fisher", bedrock: undefined, filled: false },
];
const lootZ = 26;

it("lists only container tables that both editions have", () => {
  const jar = join(paths.servers, `java-${servers.java.version}`, "versions", servers.java.version, `server-${servers.java.version}.jar`);
  const java = execFileSync("unzip", ["-Z1", jar], { encoding: "utf8", maxBuffer: 1 << 26 }).split("\n")
    .flatMap(file => /^data\/minecraft\/loot_table\/((?:chests|pots|dispensers)\/.+)\.json$/.exec(file)?.[1] ?? []);
  const bedrock = new Set(globSync("behavior_packs/*/loot_tables/**/*.json", { cwd: paths.bedrockServer }).map(file => file.replaceAll("\\", "/").replace(/^.*?\/loot_tables\/(.*)\.json$/, "$1")));
  // Chunker が変える名前
  const renamed: Record<string, string> = {
    "chests/buried_treasure": "chests/buriedtreasure", "chests/jungle_temple_dispenser": "chests/dispenser_trap", "chests/shipwreck_map": "chests/shipwreck",
    "chests/shipwreck_supply": "chests/shipwrecksupply", "chests/shipwreck_treasure": "chests/shipwrecktreasure",
  };
  expect([...bedrockContainerTables].sort()).toEqual(java.filter(name => bedrock.has(renamed[name] ?? name)).map(name => `minecraft:${name}`).sort());
});

it("matches saved lectern pages and loot tables with BDS", async () => {
  const work = mkdtempSync(join(tmpdir(), "je2be-saved-blocks-"));
  try {
    const java = await JavaServer.start({ forceload: [-16, 0, 31, 31] });
    const levels: Levels = {};
    const expected = JSON.parse(readFileSync(new URL("results.lectern-pages.json", import.meta.url), "utf8")) as Levels;
    try {
      const set = async (at: string, block: string, dimension = "overworld") => {
        const command = `execute in ${dimension} run setblock ${at} minecraft:${block}`;
        expect(await java.exec(command), command).toMatch(/Changed the block/);
      };
      for (const [row, count] of books.entries()) for (let page = 0; page < count; page++) {
        const x = 1 + 2 * page, z = 4 * row, pages = Array.from({ length: count }, (_, i) => `{raw:"p${i}"}`).join(",");
        await set(`${x} ${y} ${z}`, `lectern[facing=north,has_book=true]{Book:{id:"minecraft:written_book",count:1,components:{"minecraft:written_book_content":{title:"T",author:"A",pages:[${pages}]}}},Page:${page}}`);
        await set(`${x} ${y} ${z + 1}`, "comparator[facing=north]");
        await set(`${x} ${y} ${z + 2}`, "redstone_wire");
      }
      for (const { x, block, table } of looted) await set(`${x} ${y} ${lootZ}`, `${block}{LootTable:"${table}",LootTableSeed:5L}`);
      await java.exec("execute in the_nether run forceload add 0 0");
      await expect.poll(() => java.exec(`execute in the_nether run setblock 2 100 3 decorated_pot{LootTable:"${corridor}"}`), { timeout: 30_000 }).toMatch(/Changed the block/);
      // 比較器は 1 tick 遅れて出力する。9 ページ目の粉が最大になるまで待つ。
      const wires = async () => (await java.dump({ blocks: { from: [1, y, 0], to: [17, y, 22] } })).blocks!.filter(block => block.type === "minecraft:redstone_wire");
      await expect.poll(async () => (await wires()).every(({ states }) => Number(states!.power) > 0), { timeout: 10_000 }).toBe(true);
      for (const { pos: [x, , z], states } of await wires()) {
        const entry = levels[books[(z - 2) / 4]!] ??= { java: [], bedrock: [], spread: [] };
        entry.java[(x - 1) / 2] = Number(states!.power);
      }
    } finally { await java.stop(); }

    const regions = join(new JavaWorld(java.worldDirectory).dimensionDir(), "region");
    let aged = 0;
    for (const name of readdirSync(regions).filter(file => file.endsWith(".mca"))) {
      const bytes = rewriteRegion(new Uint8Array(readFileSync(join(regions, name))), decompress, data => new Uint8Array(deflateSync(data)), chunk => {
        const pot = blockEntities(chunk).find(be => child(be, "x")?.value === oldPot && child(be, "z")?.value === lootZ);
        pot?.value.set("sherds", nbt.list("string", oldSherds.map(nbt.string)));
        if (pot) aged++;
        return pot && chunk;
      });
      if (bytes) writeFileSync(join(regions, name), bytes);
    }
    expect(aged).toBe(1);

    const output = join(work, "converted");
    const report = convertWorld(java.worldDirectory, output, {
      java: paths.java, chunkerJar: join(paths.servers, "tools", `chunker-cli-${servers.chunker.version}.jar`), rewrite: await rewriteResources(),
    });
    const bds = await BedrockServer.start({ world: output, tickingArea: [-16, 0, 31, 31] });
    try {
      const save = async (name: string, from: string, to: string, dimension = "overworld") =>
        (await bds.exec(`execute in ${dimension} run structure save je2be:${name} ${from} ${to} false disk true`)).result?.successCount;
      // 読み込んだ直後の粉は Java の保存値のままで、BDS は比較器をチャンクごとに遅れて計算し直す。記録した値に落ち着くまで読み直す。
      const settled = () => Object.entries(levels).every(([count, { bedrock }]) => JSON.stringify(bedrock) === JSON.stringify(expected[count]?.bedrock));
      for (const deadline = Date.now() + 30_000; ;) {
        const wires = await bds.request<{ pos: number[]; type: string; states?: Record<string, number> }[]>("blocks", { from: [1, y, 0], to: [17, y, 22] });
        for (const { pos: [x, , z], type, states } of wires.result ?? []) {
          if (type === "minecraft:redstone_wire") levels[books[(z! - 2) / 4]!]!.bedrock[(x! - 1) / 2] = states!.redstone_signal!;
        }
        if (settled() || Date.now() > deadline) break;
        await waitBedrockTicks(bds, 5);
      }
      expect(await save("saved", `-3 ${y} 0`, `17 ${y} ${lootZ}`)).toBe(1);
      await bds.exec("execute in nether run tickingarea add 0 0 0 15 0 15 saved_blocks true");
      await expect.poll(() => save("nether", "2 100 3", "2 100 3", "nether"), { timeout: 30_000 }).toBe(1);
      for (const { x } of looted) expect((await bds.exec(`setblock ${x} ${y - 1} ${lootZ} hopper`)).result?.successCount).toBe(1);
      await waitBedrockTicks(bds, 60);
      expect(await save("hoppers", `-3 ${y - 1} ${lootZ}`, `13 ${y - 1} ${lootZ}`)).toBe(1);
    } finally { await bds.stop(); }

    const read = (name: string): Plain[] => {
      const structure = child(readNbt(readSavedStructure(join(paths.bedrockServer, "worlds", "je2be-test", "db"), `je2be:${name}`), "bedrock").tag, "structure");
      const data = child(child(child(structure, "palette"), "default"), "block_position_data");
      if (data?.type !== "compound") throw new Error("missing structure block positions");
      return [...data.value.values()].map(entry => nbtToPlain(child(entry, "block_entity_data")!) as Plain);
    };
    const saved = read("saved"), hoppers = read("hoppers");
    for (const { x, z, page } of saved.filter(({ id }) => id === "Lectern")) levels[books[z / 4]!]!.spread[(x - 1) / 2] = page as number;
    for (const { x, block, table, bedrock, filled } of looted) {
      const name = `${block} ${table}`;
      expect(saved.find(be => be.x === x && be.z === lootZ)!.LootTable, name).toBe(bedrock);
      expect((hoppers.find(be => be.x === x)!.Items as unknown[]).length > 0, name).toBe(filled);
    }
    expect(saved.find(be => be.x === oldPot && be.z === lootZ)!.sherds).toEqual(oldSherds);
    expect(read("nether")).toMatchObject([{ id: "DecoratedPot", LootTable: "loot_tables/pots/trial_chambers/corridor.json" }]);

    const results = process.env.JE2BE_SAVED_BLOCKS_RESULTS;
    if (results) writeFileSync(results, `{\n${Object.entries(levels).map(([count, entry]) => `  "${count}": ${JSON.stringify(entry)}`).join(",\n")}\n}\n`);
    expect(levels).toEqual(expected);

    const warnings = collectWarnings(report).filter(({ area }) => area === "item").map(({ code, severity, where }) => `${code} ${severity} ${where}`);
    expect(warnings.sort()).toEqual([
      ...books.flatMap((count, row) => Array.from({ length: count - 1 }, (_, i) => `ITEM_LECTERN_PAGE caution minecraft:overworld (${3 + 2 * i}, ${y}, ${4 * row}) の minecraft:lectern`)),
      ...looted.filter(({ filled }) => !filled).map(({ x, block }) => `ITEM_CONTAINER_LOOT_TABLE action minecraft:overworld (${x}, ${y}, ${lootZ}) の minecraft:${block}`),
    ].sort());
  } finally { rmSync(work, { recursive: true, force: true }); }
});
