// 変換器の CLI。
// 使い方: node packages/converter/src/cli.ts extract <Javaワールドのディレクトリ> [--summary] [--no-entities] [--blocks <blocks.json>]
// --blocks を省くと、ワールドの版の blocks.json（npm run setup:converter -- <版> で作る）を servers/ から探し、なければ固定版で代用する
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { child } from "@je2be/core";
import { loadBlockDefaults } from "./block-defaults.ts";
import { extractWorld } from "./extract.ts";
import { javaGrammarSources } from "./java-grammars.ts";
import { JavaWorld, readGzipNbt } from "./java-world.ts";
import { missingGrammarGuidance } from "./grammar-guidance.ts";
import { installedBlocksJson } from "./world-grammar.ts";
import { convertOutput } from "./convert-output.ts";

const [cmd, dir, ...flags] = process.argv.slice(2);
if (cmd === "convert" && dir) {
  try {
    const options: Record<string, string> = {};
    const supported = new Set(["out", "report", "java", "chunker", "commands", "blocks", "mappings", "rewrites"]);
    for (let i = 0; i < flags.length; i += 2) {
      const key = flags[i]!.replace(/^--/, "");
      const value = flags[i + 1];
      if (!flags[i]!.startsWith("--") || !supported.has(key) || !value || value.startsWith("--") || options[key] !== undefined) throw new Error("convert のオプションが不正です");
      options[key] = value;
    }
    console.log(JSON.stringify(convertOutput(dir, options.out, options), null, 2));
    process.exit(0);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
if (cmd !== "extract" || !dir) {
  console.error("usage: node packages/converter/src/cli.ts extract <world-dir> [--summary] [--no-entities]\n       node packages/converter/src/cli.ts convert <world-dir|distribution.zip> [--out <directory|file.mcworld>] [--report <file.json>] [--rewrites <directory>]");
  process.exit(2);
}
function findBlocksJson(world: string): string | undefined {
  const i = flags.indexOf("--blocks");
  if (i >= 0) return flags[i + 1];
  const servers = join(dirname(fileURLToPath(import.meta.url)), "../../../servers");
  const dataVersion = new JavaWorld(world).dataVersion();
  const found = installedBlocksJson(dataVersion, servers);
  if (found && !found.exact) console.error(`warning: DataVersion ${dataVersion ?? "不明"} の blocks.json がないため、固定版の既定状態で代用する。${missingGrammarGuidance({ dataVersion })}`);
  return found?.path;
}
/** 作品の版と、有効な組み込みのパック。検証シナリオの `java` にそのまま写せる（#1448）。固定した版にないワールドの version は null */
function sourceJava(world: string): { version: string | null; enabledPacks: string[] } {
  const data = child(readGzipNbt(join(world, "level.dat")), "Data");
  const version = child(data, "DataVersion"), enabled = child(child(data, "DataPacks"), "Enabled");
  return {
    version: javaGrammarSources().find(({ dataVersion }) => version?.type === "int" && dataVersion === version.value)?.version ?? null,
    enabledPacks: (enabled?.type === "list" ? enabled.value : []).flatMap((id) => id.type === "string" && id.value !== "vanilla" && !id.value.startsWith("file/") ? [id.value] : []),
  };
}
const blocks = findBlocksJson(dir);
if (!blocks) console.error("warning: blocks.json がない。既定値の状態が省かれたブロックの向きが取れない（npm run setup:converter -- --accept-mojang-eula で作る。Minecraft EULA への同意が必要）");
const x = extractWorld(dir, { entities: !flags.includes("--no-entities"), ...(blocks ? { blockDefaults: loadBlockDefaults(blocks) } : {}) });
if (flags.includes("--summary")) {
  const kinds: Record<string, number> = {};
  for (const c of x.commandBlocks) kinds[c.kind ?? "unknown"] = (kinds[c.kind ?? "unknown"] ?? 0) + 1;
  const lengths: Record<string, number> = {};
  for (const ch of x.chains) {
    const k = ch.length >= 11 ? "11+" : ch.length >= 4 ? "4-10" : ch.length >= 2 ? "2-3" : "1";
    lengths[k] = (lengths[k] ?? 0) + 1;
  }
  console.log(JSON.stringify({
    dataVersion: x.dataVersion,
    java: sourceJava(dir),
    dimensions: x.dimensions,
    commandBlocks: x.commandBlocks.length,
    kinds,
    chains: x.chains.length,
    chainLengths: lengths,
    orphanChainBlocks: x.orphanChainBlocks.length,
    objectives: x.scores.length,
    storage: Object.keys(x.storage).length,
    entities: x.entities.length,
  }, null, 2));
} else {
  console.log(JSON.stringify(x, null, 2));
}
