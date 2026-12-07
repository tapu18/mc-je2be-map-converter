import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { MappingLookup, nbt, writeNbt } from "@je2be/core";
import { paths } from "@je2be/bridge";
import { collectDatapacks } from "../../packages/converter/src/datapacks.ts";
import { fixedJavaDataVersion, javaGrammarSources, setupJavaGrammar } from "../../packages/converter/src/java-grammars.ts";

/** Lines per function, near the corpus ratio (10,244 lines in 803 functions, #631), raised only to stay under the converter's 10,000-file pack limit. */
export const linesPerFunction = (lines: number) => Math.max(12, Math.ceil(lines / 9000));
/** Synthetic lines, not taken from any distributed map. Mixes plain score, execute, storage, text and native lines. */
export const mix = [
  "scoreboard players operation #value bench += #one bench",
  "execute as @a[scores={bench=1..}] at @s if block ~ ~-1 ~ minecraft:stone run scoreboard players add @s bench 1",
  "data modify storage bench:state value set value {a:1,b:[1,2,3],c:\"text\"}",
  'tellraw @a [{"text":"Hello ","color":"gold"},{"score":{"name":"@s","objective":"bench"}},{"text":" points","bold":true}]',
  "execute if score #gate bench matches 1 run function bench:f0",
  "setblock 20 -59 0 minecraft:gold_block",
];

/** Convert a synthetic JE datapack of `lines` function lines with the product's `collectDatapacks`. */
export async function syntheticDatapacks(root: string, lines: number) {
  const java = join(root, "java"), folder = join(java, "datapacks/bench");
  mkdirSync(join(folder, "data/bench/function"), {recursive: true});
  mkdirSync(join(folder, "data/minecraft/tags/function"), {recursive: true});
  const servers = JSON.parse(readFileSync(new URL("../../tools/servers.json", import.meta.url), "utf8"));
  const grammar = await setupJavaGrammar(javaGrammarSources().find(g => g.version === servers.java.version)!);
  writeFileSync(join(java, "level.dat"), gzipSync(writeNbt({name: "", tag: nbt.compound({Data: nbt.compound({DataVersion: nbt.int(fixedJavaDataVersion), DataPacks: nbt.compound({Enabled: nbt.list("string", [nbt.string("vanilla"), nbt.string("file/bench")]), Disabled: nbt.list("string", [])})})})}, "java")));
  writeFileSync(join(folder, "pack.mcmeta"), JSON.stringify({pack: {min_format: [grammar.packFormat, grammar.packMinor ?? 0], max_format: [grammar.packFormat, grammar.packMinor ?? 0]}}));
  // Only load and tick run; the bulk is loaded but never executed, like most functions of a map at startup.
  writeFileSync(join(folder, "data/bench/function/load.mcfunction"), "scoreboard players set #loaded bench 1\n");
  writeFileSync(join(folder, "data/bench/function/tick.mcfunction"), "scoreboard players add #ticks bench 1\n");
  writeFileSync(join(folder, "data/minecraft/tags/function/load.json"), JSON.stringify({values: ["bench:load"]}));
  writeFileSync(join(folder, "data/minecraft/tags/function/tick.json"), JSON.stringify({values: ["bench:tick"]}));
  const perFunction = linesPerFunction(lines);
  for (let f = 0; f * perFunction < lines; f++) {
    const count = Math.min(perFunction, lines - f * perFunction);
    writeFileSync(join(folder, `data/bench/function/f${f}.mcfunction`), Array.from({length: count}, (_, i) => mix[(f * perFunction + i) % mix.length]).join("\n") + "\n");
  }
  const mappings = new MappingLookup(JSON.parse(readFileSync(paths.mappings, "utf8")));
  const converted = collectDatapacks(java, {mappings, blocksJson: paths.blocksReport});
  return {converted, grammar: grammar.version, functions: Math.ceil(lines / perFunction) + 2, perFunction};
}
