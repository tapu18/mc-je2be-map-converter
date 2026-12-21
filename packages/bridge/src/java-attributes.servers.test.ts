// Java の属性の値域・エンティティ種別ごとの保有と基礎値（#1197）。packages/core の表を Java 版サーバーで測り直して照合する。
// JE2BE_ATTRIBUTE_RECORD=1 を付けると、表（java-attributes.ts の生成部分）と poc/attribute/results.java.json を書き直す。
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { JAVA_ATTRIBUTES, JAVA_SPAWN_BASES, javaDefaultAttributes, type JavaSpawnBase } from "@je2be/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JavaServer } from "./index.ts";
import { repoRoot } from "./paths.ts";

const fixed = JSON.parse(readFileSync(join(repoRoot, "tools", "servers.json"), "utf8")) as { java: { version: string; packFormat: number } };
const registries = JSON.parse(readFileSync(join(repoRoot, "servers", `reports-${fixed.java.version}`, "reports", "registries.json"), "utf8")) as
  Record<string, { entries: Record<string, unknown> }>;
const ids = (registry: string): string[] => Object.keys(registries[registry]!.entries).map(id => id.replace(/^minecraft:/, "")).sort();
const attributes = ids("minecraft:attribute");
const types = ids("minecraft:entity_type");

// 種別の初期値を変えうる保存データ。どの種別に効くかは決めつけず、全種別に与えて違いを見る。
const variants: Record<string, string> = {
  size0: "Size:0", size3: "Size:3", size7: "Size:7",
  baby: "Age:-24000,IsBaby:1b", owned: "Owner:[I;1,2,3,4]"
};
const SAMPLES = 30;
const tableFile = join(repoRoot, "packages", "core", "src", "features", "attribute", "java-attributes.ts");
type Rows = Map<string, Map<string, number[]>>;

let java: JavaServer;
let pack: string;
const kinds: Record<string, string> = {};
beforeAll(async () => {
  pack = mkdtempSync(join(tmpdir(), "je2be-attributes-"));
  mkdirSync(join(pack, "data", "probe", "function"), { recursive: true });
  writeFileSync(join(pack, "pack.mcmeta"), JSON.stringify({ pack: { description: "", min_format: fixed.java.packFormat, max_format: fixed.java.packFormat } }));
    java = await JavaServer.startCarpet({ datapacks: [pack] });
  await java.exec("difficulty hard");
  await java.exec("tick freeze"); // 召喚した後に AI・日光・寿命で変わらないようにする
  for (const t of types) {
    const out = await java.exec(`execute positioned 56.5 -50 56.5 summon ${t} run attribute @s max_health base get`);
    kinds[t] = /^The base value of/.test(out) ? "living" : /not a valid entity for this command/.test(out) ? "other" : out;
  }
  // パックは起動時にワールドへコピーされる。種別を調べた後の関数はコピー先に書く
  const functions = join(java.worldDirectory, "datapacks", basename(pack), "data", "probe", "function");
  mkdirSync(functions, { recursive: true });
  const write = (name: string, lines: string[]) => writeFileSync(join(functions, `${name}.mcfunction`), lines.join("\n"));
  const living = types.filter(t => kinds[t] === "living");
  const at = "8.5 -50 8.5";
  // attribute の応答は表示名だけを含むため、チーム名の接頭辞で種別を見分ける。
  write("teams", [...living, "player"].flatMap(t => [`team add ${t}`, `team modify ${t} prefix "<${t}>"`]));
  write("join", living.map(t => `team join ${t} @e[type=${t},tag=probe]`));
  // NBT を付けた summon は出現時の初期化（finalizeSpawn）を行わず、execute summon は行う。両方を測る。
  write("plain", living.map(t => `summon ${t} ${at} {Tags:["probe"]}`));
  for (const [name, data] of Object.entries(variants)) write(name, living.map(t => `summon ${t} ${at} {Tags:["probe"],${data}}`));
  write("natural", living.map(t => `execute positioned ${at} summon ${t} run tag @s add probe`));
  await java.exec("reload");
  for (let tries = 0; /Unknown function/.test(await java.exec("function probe:teams")); tries++) {
    if (tries > 100) throw new Error("probe functions did not load");
    await new Promise(r => setTimeout(r, 250));
  }
}, 240_000);
afterAll(async () => { await java?.stop(); if (pack) rmSync(pack, { recursive: true, force: true }); });

async function read(what: "base get" | "get", target = "@e[tag=probe]"): Promise<Rows> {
  const rows: Rows = new Map();
  for (const attribute of attributes) {
    const out = await java.exec(`execute as ${target} run attribute @s ${attribute} ${what}`);
    for (const m of out.matchAll(/for entity <([a-z_]+)>.*? is (-?[\d.]+(?:E-?\d+)?)(?=The |\s|$)/g)) {
      const row = rows.get(m[1]!) ?? new Map<string, number[]>();
      rows.set(m[1]!, row);
      row.set(attribute, [...row.get(attribute) ?? [], Number(m[2])]);
    }
  }
  return rows;
}
async function summon(kind: string, times = 1): Promise<void> {
  await java.exec("tag @e remove probe");
  // 凍結中のため前の個体は残しても影響しない。タグを外して対象から除く
  for (let i = 0; i < times; i++) await java.exec(`function probe:${kind}`);
  await java.exec("function probe:join");
}

const single = (type: string, attribute: string, values: number[]): number => {
  if (new Set(values).size !== 1) throw new Error(`${type} ${attribute}: ${values.join(", ")}`);
  return values[0]!;
};
/** 各種別が times 体ずつ全属性を同じように持つことを確かめ、値が1つに決まる表にする。 */
const constant = (rows: Rows, times = 1): Table => Object.fromEntries([...rows].map(([type, row]) => [type, Object.fromEntries([...row].map(([attribute, values]) => {
  if (values.length !== times) throw new Error(`${type} ${attribute}: ${values.length} values`);
  return [attribute, single(type, attribute, values)];
}))]));
type Table = Record<string, Record<string, number>>;

describe("Java の属性", () => {
  it("値域・保有属性・基礎値の表が実測と一致する", async () => {
    const living = types.filter(t => kinds[t] === "living");
    expect(Object.entries(kinds).filter(([, kind]) => kind !== "living" && kind !== "other")).toEqual([
      ["fishing_bobber", expect.any(String)], ["player", expect.any(String)]
    ]);

    // 偽プレイヤーは Carpet が作る。base reset の戻り先（種別の既定値）も合わせて測る。
    await java.spawnFakePlayer("Bot", [2.5, -60, 2.5]);
    await java.exec("team join player Bot");
    await java.exec("gamemode survival Bot");
    await java.exec("tag Bot add probe");
    await java.exec("function probe:plain");
    await java.exec("function probe:join");
    const nbtSpawn = constant(await read("base get"));
    expect(Object.keys(nbtSpawn).sort()).toEqual([...living, "player"].sort());

    // 値域: 桁の大きい基礎値を入れると、base get はそのまま、get は値域に丸めて返す。
    const range: Record<string, { min: number; max: number }> = {};
    for (const [value, edge] of [["-1000000000000", "min"], ["1000000000000", "max"]] as const) {
      for (const a of attributes) await java.exec(`execute as @e[tag=probe] run attribute @s ${a} base set ${value}`);
      expect(new Set(Object.values(constant(await read("base get"))).flatMap(row => Object.values(row)))).toEqual(new Set([Number(value)]));
      const clamped = constant(await read("get"));
      for (const a of attributes) {
        const seen = new Set(Object.values(clamped).flatMap(row => a in row ? [row[a]!] : []));
        range[a] = { ...range[a]!, [edge]: single("*", a, [...seen]) };
      }
    }
    for (const a of attributes) await java.exec(`execute as @e[tag=probe] run attribute @s ${a} base reset`);
    const defaults = constant(await read("base get"));

    const varied: Record<string, Table> = {};
    for (const name of Object.keys(variants)) { await summon(name); varied[name] = constant(await read("base get")); }
    await summon("natural", SAMPLES);
    const naturalRows = await read("base get");
    const naturalValues = await read("get");

    // 既定値と違う基礎値で現れる種別と、その理由
    const spawn: Record<string, Record<string, JavaSpawnBase>> = {};
    const observed: Record<string, Record<string, number[]>> = {};
    const modified: Record<string, string[]> = {};
    for (const type of living) {
      for (const [a, base] of Object.entries(defaults[type]!)) {
        const values = naturalRows.get(type)!.get(a)!;
        expect(values.length, `${type} ${a}`).toBe(SAMPLES);
        if (naturalValues.get(type)!.get(a)!.some((v, i) => v !== values[i])) (modified[a] ??= []).push(type);
        const nbt = nbtSpawn[type]![a]!;
        const sized = varied.size3![type]![a] !== nbt || varied.size7![type]![a] !== nbt;
        const aged = varied.baby![type]![a] !== nbt;
        const distinct = [...new Set(values)].sort((x, y) => x - y);
        const known = JAVA_SPAWN_BASES[type]?.[a];
        // 抽選で変わる値は、30体がたまたま同じでも表の分類を保つ
        const natural = sized ? "size" : aged ? "age" : distinct.length > 1 || known?.natural === "random" ? "random" : distinct[0]!;
        if (nbt !== base || natural !== base) (spawn[type] ??= {})[a] = { nbt, natural };
        if (distinct.length > 1) (observed[type] ??= {})[a] = [distinct[0]!, distinct.at(-1)!];
        expect(varied.owned![type]![a], `${type} ${a} with Owner`).toBe(nbt);
      }
    }
    const states = Object.fromEntries(Object.keys(spawn).filter(t => Object.values(spawn[t]!).some(b => b.natural === "size" || b.natural === "age"))
      .map(t => [t, Object.fromEntries(Object.entries(spawn[t]!).filter(([, b]) => b.natural === "size" || b.natural === "age")
        .map(([a]) => [a, Object.fromEntries(["size0", "size3", "size7", "baby"].map(v => [v, varied[v]![t]![a]]))]))]));

    if (process.env.JE2BE_ATTRIBUTE_RECORD) {
      // 全種別が共通に持つ属性は最も多い値を共通の表に置き、種別ごとの表は違う分だけにする
      const shared: Record<string, number> = {};
      for (const a of attributes) {
        const values = living.map(t => defaults[t]![a]);
        if (values.includes(undefined)) continue;
        const count = (v: number | undefined) => values.filter(x => x === v).length;
        shared[a] = [...new Set(values as number[])].sort((x, y) => count(y) - count(x))[0]!;
      }
      const byType = Object.fromEntries([...living, "player"].sort().map(t => [t, Object.fromEntries(Object.entries(defaults[t]!).filter(([a, v]) => shared[a] !== v))]));
      const lines = (o: object) => `{\n${Object.entries(o).map(([k, v]) => `  ${k}: ${JSON.stringify(v).replace(/"([a-z_]+)":/g, " $1: ").replace(/\}/g, " }").replace(/\{ \}/g, "{}").replace(/,(?! )/g, ", ").replace(/, {2}/g, ", ")}`).join(",\n")}\n}`;
      const source = readFileSync(tableFile, "utf8");
      const mark = "// ---- 生成部分 ----\n";
      writeFileSync(tableFile, `${source.slice(0, source.indexOf(mark) + mark.length)}
/** 属性の値域。基礎値は範囲外のまま保存され、計算後の値（attribute get）だけがこの範囲に収まる。 */
export const JAVA_ATTRIBUTES = ${lines(range)} as const satisfies Record<string, JavaAttributeRange>;

const LIVING: Readonly<Record<string, number>> = ${lines(shared)};

const BY_TYPE: Readonly<Record<string, Readonly<Record<string, number>>>> = ${lines(byType)};

/** 既定値と違う基礎値で現れる種別と属性。載っていないものは既定値で現れる。 */
export const JAVA_SPAWN_BASES: Readonly<Record<string, Readonly<Record<string, JavaSpawnBase>>>> = ${lines(spawn)};
`);
      writeFileSync(join(repoRoot, "poc", "attribute", "results.java.json"), JSON.stringify({ java: fixed.java.version, samples: SAMPLES, other: types.filter(t => kinds[t] === "other"), states, observed, modified }, null, 1) + "\n");
      return;
    }
    expect(range).toEqual(JAVA_ATTRIBUTES);
    expect(defaults).toEqual(Object.fromEntries([...living, "player"].map(t => [t, javaDefaultAttributes(t)])));
    expect(types.filter(t => javaDefaultAttributes(t) === undefined)).toEqual(types.filter(t => kinds[t] !== "living" && t !== "player"));
    // Carpet の偽プレイヤーは step_height だけ既定値と違う値（float の 0.6）で現れる
    expect(nbtSpawn.player).toEqual({ ...defaults.player, step_height: Math.fround(0.6) });
    expect(spawn).toEqual(JAVA_SPAWN_BASES);
    const recorded = JSON.parse(readFileSync(join(repoRoot, "poc", "attribute", "results.java.json"), "utf8"));
    expect(states).toEqual(recorded.states);
  }, 280_000);
});
