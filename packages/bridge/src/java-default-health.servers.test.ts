// 保存エンティティの既定の Health（#665）。変換器の表（JAVA_DEFAULT_HEALTH）を Java 版サーバーで測り直し、
// 実際に保存される Health と max_health 属性の組で hasDefaultHealth が満タンを見分けることを確かめる。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { javaEntityName, javaItemName, nbt, parseSnbt, type NbtCompound, type NbtTag } from "@je2be/core";
import { hasDefaultHealth, JAVA_DEFAULT_HEALTH, JAVA_DEFAULT_LOOKS, LEGACY_LOOKS } from "@je2be/converter";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JavaServer } from "./index.ts";
import { repoRoot } from "./paths.ts";

const fixed = JSON.parse(readFileSync(join(repoRoot, "tools", "servers.json"), "utf8")) as { java: { version: string } };
const registries = JSON.parse(readFileSync(join(repoRoot, "servers", `reports-${fixed.java.version}`, "reports", "registries.json"), "utf8")) as
  Record<string, { entries: Record<string, unknown> }>;
const DATA = /has the following entity data: (.*)$/s;
// 召喚ごとに大きさが決まり、Health も変わる種類（#696）。3回の召喚が同じ大きさになることがあるため、値の揃い方ではなく名前で除く。
const SIZED = new Set(["minecraft:slime", "minecraft:magma_cube"]);

describe("Java の既定の Health", () => {
  let java: JavaServer;
  beforeAll(async () => { java = await JavaServer.start(); }, 240_000);
  afterAll(async () => { await java?.stop(); });

  it("召喚直後の Health の表が実測と一致する", async () => {
    const measured: Record<string, number> = {};
    for (const id of Object.keys(registries["minecraft:entity_type"]!.entries).sort()) {
      if (SIZED.has(id)) continue;
      // execute summon の run は召喚と同じ tick で読むため、日光やAIで体力が変わる前の値になる。
      const values = new Set<string>();
      for (let i = 0; i < 3; i++) values.add(await java.exec(`execute positioned 8.5 -60 8.5 summon ${id} run data get entity @s Health`));
      await java.exec("kill @e[type=!player]");
      const health = [...values].map(v => /entity data: ([\d.]+)f$/.exec(v)?.[1]);
      // Health のない・float でない種類は表に載せない。それ以外で召喚ごとに値が変わる種類は、表に載せられないので失敗させる。
      if (health.some(h => h === undefined)) continue;
      measured[id.replace(/^minecraft:/, "")] = health.length === 1 ? Number(health[0]) : NaN;
    }
    expect(measured).toEqual(JAVA_DEFAULT_HEALTH);
  }, 300_000);

  // 保存エンティティの見た目・状態の既定値（#1002）。サーバーの起動を増やさないためここで測る。
  it("タグだけを付けた召喚の見た目・状態の表が実測と一致する", async () => {
    const saved = async (type: string) => {
      await java.exec("kill @e[type=!player]");
      await java.exec(`summon minecraft:${type} 8.5 -60 8.5 {Tags:["looks"]}`);
      const data = DATA.exec(await java.exec("data get entity @e[tag=looks,limit=1]"));
      return (parseSnbt(data![1]!) as NbtCompound).value;
    };
    const measured: Record<string, Record<string, unknown>> = {};
    for (const [type, looks] of Object.entries(JAVA_DEFAULT_LOOKS)) {
      const entity = await saved(type);
      measured[type] = Object.fromEntries(Object.keys(looks).map(key => {
        const value = entity.get(key)?.value;
        return [key, typeof value === "string" ? value.replace(/^minecraft:/, "") : value];
      }));
    }
    expect(measured).toEqual(JAVA_DEFAULT_LOOKS);
    for (const [type, looks] of Object.entries(LEGACY_LOOKS)) {
      const entity = await saved(type);
      for (const key of Object.keys(looks)) expect(entity.has(key), `${type} ${key}`).toBe(false);
    }
    await java.exec("kill @e[type=!player]");
  }, 120_000);

  it("保存された満タン・減った体力を見分ける", async () => {
    const read = async (tag: string): Promise<NbtTag> => {
      const fields = new Map<string, NbtTag>();
      for (const key of ["Health", "attributes"]) {
        const out = await java.exec(`data get entity @e[tag=${tag},limit=1] ${key}`);
        const m = DATA.exec(out);
        if (m) fields.set(key, parseSnbt(m[1]!));
      }
      return nbt.compound(fields);
    };
    // 前のテストの召喚と kill は、雪（snow_golem）や落とし物を (8, -60, 8) の周りに残す（#696 で実測）。
    // 残り物で体力が変わらないよう、エンティティを消し、離れた場所を空気にしてから召喚する。
    await java.exec("kill @e[type=!player]");
    await java.exec("fill 36 -60 36 44 -56 44 air");
    await java.exec("difficulty normal");
    await java.exec("time set midnight");
    for (const [type, tag] of [["zombie", "hp_zombie"], ["zombie", "hp_hurt"], ["horse", "hp_horse"], ["slime", "hp_slime"], ["villager", "hp_villager"]]) {
      await java.exec(`summon minecraft:${type} 40.5 -60 40.5 {Tags:["${tag}"],NoAI:1b,PersistenceRequired:1b}`);
    }
    await java.exec("damage @e[tag=hp_hurt,limit=1] 3 minecraft:generic");
    // 召喚の後の tick を進め、保存して読み直した状態でも同じになることを見る。
    await new Promise(r => setTimeout(r, 500));
    await java.exec("save-all flush");
    for (const tag of ["hp_zombie", "hp_horse", "hp_slime", "hp_villager"]) {
      const saved = await read(tag);
      expect(hasDefaultHealth(tag === "hp_zombie" ? "minecraft:zombie" : `minecraft:${tag.slice(3)}`, saved as never), `${tag}: ${JSON.stringify(Object.fromEntries([...(saved.value as Map<string, NbtTag>)].map(([k, v]) => [k, k === "Health" ? v.value : "…"])))}`).toBe(true);
    }
    expect(hasDefaultHealth("minecraft:zombie", await read("hp_hurt") as never)).toBe(false);
  }, 120_000);

  // name= が比べる、名前のないエンティティと落下アイテムの名前（#1210）。サーバーの起動を増やさないためここで測る。
  it("種類とアイテムの英語名の表が name= と一致する", async () => {
    // 名前がデータで変わる種類（falling_block・item）、召喚できない player・fishing_bobber は別に扱う。
    const skipped = new Set(["player", "fishing_bobber", "falling_block", "item"].map(id => `minecraft:${id}`));
    // 名前が中身で変わるアイテム。ランタイムも表を使わない。
    const variable = new Set(["air", "potion", "splash_potion", "lingering_potion", "tipped_arrow"].map(id => `minecraft:${id}`));
    const entities = Object.keys(registries["minecraft:entity_type"]!.entries).filter(id => !skipped.has(id));
    const items = Object.keys(registries["minecraft:item"]!.entries).filter(id => !variable.has(id));
    const probe = (kind: string, id: string, extra: string, name: string) => [
      `summon ${kind} 8.5 100 8.5 {Tags:["named"]${extra}}`,
      `execute if entity @e[tag=named,name=${JSON.stringify(name)}] run scoreboard players add matched names 1`,
      `execute unless entity @e[tag=named,name=${JSON.stringify(name)}] run data modify storage t:names wrong append value ${JSON.stringify(id)}`,
      "kill @e[tag=named]",
    ];
    const lines = [
      ...entities.flatMap(id => probe(id, id, "", javaEntityName(id))),
      ...items.flatMap(id => probe("item", `item ${id}`, `,Item:{id:${JSON.stringify(id)},count:1}`, javaItemName(id))),
    ];
    const functions = join(java.worldDirectory, "datapacks", "names", "data", "t", "function");
    mkdirSync(functions, { recursive: true });
    writeFileSync(join(java.worldDirectory, "datapacks", "names", "pack.mcmeta"), JSON.stringify({ pack: { description: "names", min_format: 121, max_format: 121 } }));
    writeFileSync(join(functions, "names.mcfunction"), lines.join("\n") + "\n");
    await java.exec("gamerule max_command_sequence_length 1000000");
    await java.exec("scoreboard objectives add names dummy");
    await java.exec("data modify storage t:names wrong set value []");
    await java.exec("reload");
    await expect.poll(() => java.exec("datapack list enabled"), { timeout: 30_000 }).toContain("file/names");
    await java.exec("function t:names");
    await expect.poll(() => java.exec("scoreboard players get matched names"), { timeout: 60_000 }).toMatch(/has \d+ /);
    expect(JSON.parse(/contents: (.*)$/s.exec(await java.exec("data get storage t:names wrong"))![1]!)).toEqual([]);
    expect(await java.exec("scoreboard players get matched names")).toContain(`has ${entities.length + items.length} `);
  }, 120_000);
});
