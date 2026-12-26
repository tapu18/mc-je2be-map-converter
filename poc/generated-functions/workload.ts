import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { paths } from "@je2be/bridge";
import { MappingLookup, nbt, writeNbt } from "@je2be/core";
import { collectDatapacks } from "../../packages/converter/src/datapacks.ts";
import { fixedJavaDataVersion, javaGrammarSources, setupJavaGrammar } from "../../packages/converter/src/java-grammars.ts";

const repeat = (lines: readonly string[], count: number) => Array.from({length: count}, (_, i) => lines[i % lines.length]!);

/** `poc/function-tick-cost` の基底 5 行。 */
export const syntheticMix = [
  "scoreboard players operation #value bench += #one bench",
  "execute if score #gate bench matches 0 run scoreboard players set #gate bench 0",
  "execute as @e[tag=bench] at @s if block ~ ~-1 ~ minecraft:stone run scoreboard players add @s bench 1",
  "data modify storage bench:state value set value 1",
  "setblock 20 -59 0 minecraft:gold_block",
];

/**
 * 形ごとの負荷。1 つの関数に同じ形を 50 行並べる。エンティティは `bench`（armor_stand、`few` は 3 体、`many` は全部）。
 * 名前は結果の表の行になる。
 */
export const forms: Record<string, readonly string[]> = {
  "score-operation": ["scoreboard players operation #value bench += #one bench"],
  "score-condition": ["execute if score #gate bench matches 0 run scoreboard players add #value bench 1"],
  "score-condition-false": ["execute if score #gate bench matches 1 run scoreboard players add #value bench 1"],
  "storage-condition": ["execute if data storage bench:state {phase:1} run scoreboard players add #value bench 1"],
  "storage-set": ["data modify storage bench:state value set value 1", "data modify storage bench:state value set value 2"],
  "storage-copy": ["data modify storage bench:state copy set from storage bench:state value"],
  "storage-get": ["execute store result score #read bench run data get storage bench:state value"],
  "function-call": ["function bench:leaf"],
  "as-function": ["execute as @e[tag=few] run function bench:leaf"],
  "as-at-block-score": ["execute as @e[tag=few] at @s if block ~ ~-1 ~ minecraft:stone run scoreboard players add @s bench 1"],
  "as-score-compare": ["execute as @e[tag=few] if score @s bench >= #gate bench run scoreboard players add @s bench 1"],
  "entity-condition": ["execute if entity @e[tag=few,type=minecraft:armor_stand,distance=..64] run scoreboard players add #value bench 1"],
  "positioned-condition": ["execute positioned 0 -59 0 positioned ~1 ~ ~1 if block ~ ~-1 ~ minecraft:stone run scoreboard players add #value bench 1"],
  "as-store-data-get": ["execute as @e[tag=few] store result score @s bench run data get entity @s Pos[1] 10"],
  "as-data-entity": ["execute as @e[tag=few] if data entity @s {Invisible:0b} run scoreboard players add @s bench 1"],
  "native-setblock": ["setblock 20 -59 0 minecraft:gold_block", "setblock 20 -59 0 minecraft:iron_block"],
  "native-tag": ["tag @e[tag=few] add marked", "tag @e[tag=few] remove marked"],
};

/**
 * 許諾作品 1 本目の費用の上位 10 関数に多い形（#1519 の README「形」）を、自作の名前と値で並べたもの。
 * 段と終端の種類の割合を合わせてあり、作品の行・名前・座標は使っていない。
 */
export const shapes: Record<string, readonly string[]> = {
  shape: [
    "execute if data storage bench:state {phase:1} as @e[tag=few,type=minecraft:armor_stand] run function bench:shape_unit",
    "execute if data storage bench:state {phase:2} as @e[tag=few,type=minecraft:armor_stand] run function bench:shape_unit",
    "execute if data storage bench:state {phase:1} positioned as @e[tag=one,limit=1] if entity @e[tag=few,distance=..8] run function bench:shape_area",
    "execute positioned 1 -59 1 if block ~ ~-1 ~ minecraft:stone as @e[tag=few,distance=..6] run function bench:shape_unit",
    "execute positioned 1 -59 1 if block ~ ~ ~ minecraft:stone run function bench:shape_area",
    "execute if data storage bench:state {phase:1} positioned ~1 ~ ~ unless block ~ ~ ~ minecraft:stone run data modify storage bench:state hit set value 1b",
    "data modify storage bench:state hit set value 0b",
    "execute if entity @e[tag=one] run scoreboard players add #seen bench 1",
    "execute as @e[tag=few] if score @s bench >= #gate bench run tag @s add marked",
    "tag @e[tag=marked] remove marked",
    "function bench:shape_scores",
    "execute unless entity @e[tag=none] as @e[tag=one] at @s positioned ~ ~1 ~ align xyz run function bench:shape_area",
  ],
  shape_unit: [
    "execute store result score @s bench run data get entity @s Pos[1] 10",
    "execute if data entity @s {Invisible:0b} run data modify storage bench:state value set value 1",
    "execute at @s positioned ~ ~-1 ~ if block ~ ~ ~ minecraft:stone run scoreboard players add #ground bench 1",
    "execute if entity @s[tag=one] run function bench:shape_scores",
    "data modify storage bench:state value set value 2",
    "tag @s add seen",
  ],
  shape_area: [
    "execute if data storage bench:state {phase:1} if entity @e[tag=few,distance=..4] run data modify storage bench:state value set value 3",
    "execute if data storage bench:state {phase:2} run data modify storage bench:state value set value 4",
    "data modify storage bench:state copy set from storage bench:state value",
    "scoreboard players operation #sum bench = #value bench",
    "scoreboard players operation #sum bench += #one bench",
  ],
  shape_scores: [
    "scoreboard players operation #a bench = #one bench",
    "scoreboard players operation #a bench *= #three bench",
    "execute if score #a bench matches 3 if score #one bench matches 1 run scoreboard players set #b bench 5",
    "execute if score #a bench > #b bench run scoreboard players set #b bench 7",
    "execute unless score #b bench = #a bench run scoreboard players remove #b bench 1",
  ],
};

/** 予算で止まる関数と、止まらない深い呼び出し（PoC が安全予算を保つことを確かめる）。 */
const safety: Record<string, readonly string[]> = {
  forever: ["scoreboard players add #value bench 1", "function bench:forever"],
  ...Object.fromEntries(Array.from({length: 13}, (_, i) => [`fan${i}`, i === 12 ? ["scoreboard players add #value bench 1"] : [`function bench:fan${i + 1}`, `function bench:fan${i + 1}`, `function bench:fan${i + 1}`]])),
  branches: ["execute as @e[tag=many] as @e[tag=many] as @e[tag=many] run scoreboard players add #value bench 1"],
  // 段と `return run` を挟んで深くする。ネイティブのスタックは、行の中のつなぎ方で決まる。
  deep_steps: ["execute if score #depth bench matches 120.. run return 7", "scoreboard players add #depth bench 1", "execute as @e[tag=one] at @s positioned ~ ~ ~ if score #depth bench matches 1.. if entity @s run return run execute as @e[tag=one] at @s align xyz run function bench:deep_steps"],
  deep: ["execute if score #depth bench matches 120.. run return 7", "scoreboard players add #depth bench 1", "return run function bench:deep"],
};

/** 分岐の一部、または全部で失敗する行。失敗は、分岐ごとではなく行ごとに 1 回だけ報告する。 */
const failures: Record<string, readonly string[]> = {
  failures: [
    "execute as @e[tag=few] run data modify storage bench:state value set value 5",
    "execute as @e[tag=few] run data modify storage bench:state value set value 5",
    "execute as @e[tag=few] store result score @s bench run data modify storage bench:state value set value 5",
    "execute as @e[tag=few] run scoreboard players get @s nothing",
    "execute as @e[tag=few] run data remove storage bench:state copy",
    "execute as @e[tag=one] run data modify storage bench:state value set value 5",
    "execute as @e[tag=few] run function bench:failing",
  ],
  // 条件・保持者・選択の、上の形にない組み合わせ。
  variety: [
    "scoreboard players set @e[tag=few] bench 4",
    "execute as @e[tag=few,sort=nearest,limit=2] at @s rotated ~10 20 anchored eyes if score @s bench = @s bench run scoreboard players operation @s bench += #three bench",
    "execute as @e[tag=few] unless score @s bench matches 5.. run scoreboard players remove @s bench 1",
    "execute as @e[scores={bench=1..6},tag=!one] run scoreboard players operation #sum bench += @s bench",
    "execute if score @e[tag=one,limit=1] bench < #three bench run scoreboard players add #value bench 1",
    "execute if score #three bench <= #none bench run scoreboard players add #value bench 1",
    "execute unless score #none bench matches 1 run scoreboard players add #value bench 1",
    "execute if score #one nothing matches 1 run scoreboard players add #value bench 1",
    "execute store result score @e[tag=few] bench store success score #ok bench store result score @e[tag=one] bench run scoreboard players get #three bench",
    "execute as @e[tag=few] store result score #count bench store success score @s bench run function bench:give_back",
    "execute store result score #none_back bench run function bench:leaf",
    "execute store result score #x nothing run scoreboard players get #three bench",
    "execute positioned as @e[tag=one] facing 0 0 0 run scoreboard players add #value bench 1",
    "execute in minecraft:the_nether if dimension minecraft:overworld run scoreboard players add #value bench 1",
    "execute if data storage bench:state value if data storage bench:state {value:9,phase:1} run scoreboard players add #value bench 1",
    "execute if data entity @e[tag=few,limit=1] Pos[0] run data modify storage bench:state deep.list set value [1,2]",
    "execute as @e[tag=few] if block ~ ~ ~ minecraft:air run setblock 20 -59 0 minecraft:gold_block",
    "execute if entity @e[tag=few,distance=..0.6,sort=furthest] run scoreboard players add #value bench 1",
    "scoreboard players add @s bench 1",
    "execute as @e[tag=few] if score @s bench matches 1.. run return run scoreboard players get @s bench",
    "scoreboard players add #unreached bench 1",
  ],
  give_back: ["execute if entity @s[tag=one] run return 3", "execute unless entity @s[tag=one] run return fail"],
  calls_back: ["execute store result score #ret bench run function bench:variety", "execute store success score #ret2 bench run function bench:return_fan", "return run function bench:leaf"],
  return_fan: ["return run execute as @e[tag=few] run scoreboard players add @s bench 1"],
  failing: ["data modify storage bench:state value set value 5", "return fail"],
};

export const functions: Record<string, readonly string[]> = {
  ...Object.fromEntries(Object.entries(forms).map(([name, lines]) => [`form/${name}`, repeat(lines, 50)])),
  ...shapes, ...safety, ...failures,
  leaf: ["scoreboard players add #leaf bench 1"],
  synthetic: Array.from({length: 800}, (_, i) => i % 5 === 4 && Math.floor(i / 5) % 2 === 0 ? "setblock 20 -59 0 minecraft:iron_block" : syntheticMix[i % 5]!),
};

/** 合成データパックを製品の `collectDatapacks` で変換する。 */
export async function convertFunctions(all: Record<string, readonly string[]>) {
  const java = mkdtempSync(join(tmpdir(), "je2be-generated-java-")), folder = join(java, "datapacks/bench");
  try {
    const servers = JSON.parse(readFileSync(new URL("../../tools/servers.json", import.meta.url), "utf8")) as {java: {version: string}};
    const grammar = await setupJavaGrammar(javaGrammarSources().find(source => source.version === servers.java.version)!);
    const format = [grammar.packFormat, grammar.packMinor ?? 0];
    writeFileSync(join(java, "level.dat"), gzipSync(writeNbt({name: "", tag: nbt.compound({Data: nbt.compound({DataVersion: nbt.int(fixedJavaDataVersion), DataPacks: nbt.compound({Enabled: nbt.list("string", [nbt.string("vanilla"), nbt.string("file/bench")]), Disabled: nbt.list("string", [])})})})}, "java")));
    for (const [name, lines] of Object.entries(all)) {
      const file = join(folder, `data/bench/function/${name}.mcfunction`);
      mkdirSync(dirname(file), {recursive: true});
      writeFileSync(file, lines.join("\n") + "\n");
    }
    writeFileSync(join(folder, "pack.mcmeta"), JSON.stringify({pack: {min_format: format, max_format: format}}));
    const mappings = new MappingLookup(JSON.parse(readFileSync(paths.mappings, "utf8")));
    return {converted: collectDatapacks(java, {mappings, blocksJson: paths.blocksReport}), mappings, grammar: grammar.version};
  } finally { rmSync(java, {recursive: true, force: true}); }
}
