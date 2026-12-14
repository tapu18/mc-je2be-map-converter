// #1006: 飾り壺の中身・容器の鍵・ルートテーブルを安定版 Script API（2.11.0）で扱えるか。JE2BE_BLOCK_NBT_RESULTS にディレクトリを渡すと結果を書き出す。
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer } from "@je2be/bridge";
import { buildMcstructure, nbt, type NbtTag } from "@je2be/core";
import { jsonLines, writeStructure } from "../../packages/bridge/src/poc-kit.ts";
import type { Operation } from "./probe.ts";

const here = dirname(fileURLToPath(import.meta.url));
const stack = (name: string, count: number) => ({Count: nbt.byte(count), Damage: nbt.short(0), Name: nbt.string(name), WasPickedUp: nbt.byte(0)});
const blocks: Record<string, [block: string, id: string, data: Record<string, NbtTag>]> = {
  pot_item: ["decorated_pot", "DecoratedPot", {item: nbt.compound(stack("minecraft:apple", 2))}],
  pot_table: ["decorated_pot", "DecoratedPot", {LootTable: nbt.string("loot_tables/probe/one.json"), LootTableSeed: nbt.int(0)}],
  chest_table: ["chest", "Chest", {LootTable: nbt.string("loot_tables/probe/two.json"), LootTableSeed: nbt.int(0)}],
  chest_missing: ["chest", "Chest", {LootTable: nbt.string("loot_tables/probe/missing.json"), LootTableSeed: nbt.int(0)}],
  lock_string: ["barrel", "Barrel", {Lock: nbt.string("key")}],
  lock_compound: ["barrel", "Barrel", {lock: nbt.compound({items: nbt.string("minecraft:barrier")})}],
};
const pool = (name: string) => ({rolls: 1, entries: [{type: "item", name, weight: 1}]});

it("probes pot contents, container locks and loot tables through the stable Script API", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-block-nbt-"));
  try {
    cpSync(join(here, "pack"), pack, {recursive: true});
    for (const [name, [type, id, data]] of Object.entries(blocks)) {
      writeStructure(pack, name, buildMcstructure({size: [1, 1, 1], blocks: [{pos: [0, 0, 0], name: "minecraft:" + type, blockEntity: nbt.compound({id: nbt.string(id), isMovable: nbt.byte(1), ...data})}]}));
    }
    mkdirSync(join(pack, "loot_tables/probe"), {recursive: true});
    writeFileSync(join(pack, "loot_tables/probe/two.json"), JSON.stringify({pools: [pool("minecraft:stone"), pool("minecraft:dirt")]}));
    writeFileSync(join(pack, "loot_tables/probe/one.json"), JSON.stringify({pools: [pool("minecraft:stone")]}));
    await build({entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/*"]});
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 63, 63]});
    const results: Record<string, unknown> = {};
    try {
      for (const op of ["components", "potRead", "potWrite", "lock", "lootTable"] as const satisfies Operation[]) {
        const from = bds.log.length;
        bds.console(`scriptevent probe:block ${op}`);
        await bds.waitForLog(line => line.includes(`BLOCK_NBT {"op":"${op}"`), 90_000, op);
        const reply = jsonLines<{result?: unknown; error?: string}>(bds.log, "BLOCK_NBT", from)[0]!;
        if (reply.error) throw Error(`${op}: ${reply.error}`);
        results[op] = reply.result;
      }
    } finally {
      const output = process.env.JE2BE_BLOCK_NBT_RESULTS;
      if (output) writeFileSync(join(output, "results.bedrock.json"), JSON.stringify(results, null, 2) + "\n");
      await bds.stop();
    }
    expect(results).toEqual(JSON.parse(readFileSync(join(here, "results.bedrock.json"), "utf8")));
  } finally { rmSync(pack, {recursive: true, force: true}); }
});
