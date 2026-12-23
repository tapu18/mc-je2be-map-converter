// design.md 5.5 の静的な警告（#371）を配布マップで数える。
// 使い方:
//   node tools/chain-hazards-corpus.ts <sample-map または ZIP ...>
//
// ZIP を一時ディレクトリに展開し（level.dat・region・datapacks・data だけ）、変換器と同じ
// collectDatapacks と prepareWorldCommands で振り分けと警告を出す。原本は読むだけで変更しない。
// 出力は作品の連番（ZIP 名の昇順、0 起点）ごとの件数だけ。コマンドの文面・作品名・座標は出さない。
import AdmZip from "adm-zip";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { MappingTables } from "@je2be/core";
import { DEFAULT_CHUNKER_FORMAT, prepareWorldCommands } from "@je2be/converter";
import { collectDatapacks } from "../packages/converter/src/datapacks.ts";
import { terrainCommandMappings } from "../packages/converter/src/chunker-block-mappings.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const fixed = JSON.parse(readFileSync(join(root, "tools", "servers.json"), "utf8")) as { java: { version: string }; chunker: { version: string } };
const reports = join(root, "servers", `reports-${fixed.java.version}`, "reports");
const res = { commandsJson: join(reports, "commands.json"), blocksJson: join(reports, "blocks.json"), mappingsJson: join(root, "servers", "mappings", "mappings.json") };
const chunkerJar = join(root, "servers", "tools", `chunker-cli-${fixed.chunker.version}.jar`);

const inputs = process.argv.slice(2);
if (!inputs.length) throw new Error("usage: node tools/chain-hazards-corpus.ts <sample-map または ZIP ...>");
const zips = inputs.flatMap(input => statSync(input).isDirectory()
  ? readdirSync(input).filter(name => name.toLowerCase().endsWith(".zip")).sort().map(name => join(input, name)) : [input]);
const tables = JSON.parse(readFileSync(res.mappingsJson, "utf8")) as MappingTables;
const mappings = terrainCommandMappings(tables, chunkerJar, DEFAULT_CHUNKER_FORMAT);

/** Keep only world data and reject unsafe names. Embedded world ZIPs are searched one level deep. */
function extractWorlds(zip: AdmZip, work: string, depth = 0): string[] {
  const entries = zip.getEntries();
  const roots = entries.map(e => e.entryName).filter(n => n === "level.dat" || n.endsWith("/level.dat")).map(n => n.slice(0, -"level.dat".length));
  const worlds: string[] = [];
  for (const [index, prefix] of roots.entries()) {
    const target = join(work, `world-${depth}-${worlds.length}-${index}`);
    mkdirSync(target);
    for (const entry of entries) {
      const name = entry.entryName;
      if (entry.isDirectory || !name.startsWith(prefix)) continue;
      const rel = name.slice(prefix.length);
      const parts = rel.split("/");
      if (parts.some(p => !p || p === "." || p === "..") || rel.includes("\\") || rel.includes(":")) continue;
      if (!(rel === "level.dat" || /(^|\/)region\/r\.-?\d+\.-?\d+\.mca$/.test(rel) || rel.startsWith("datapacks/") || rel.startsWith("data/") || /^dimensions\/[^/]+\/[^/]+\/data\//.test(rel))) continue;
      const file = join(target, ...parts);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, entry.getData(), { flag: "wx" });
    }
    worlds.push(target);
  }
  if (!roots.length && depth === 0) {
    for (const entry of entries) if (!entry.isDirectory && entry.entryName.toLowerCase().endsWith(".zip")) {
      const child = new AdmZip(entry.getData());
      if (child.getEntries().some(e => e.entryName.endsWith("level.dat"))) worlds.push(...extractWorlds(child, work, depth + 1));
    }
  }
  return worlds;
}

const kinds = ["runtime_success_read", "runtime_native_state", "repeat_chunk_state", "repeat_block_state", "command_block_write"] as const;
type Tally = Record<string, number>;
const total: Tally = {};
const reasons: Tally = {};
const add = (tally: Tally, key: string, n = 1) => { tally[key] = (tally[key] ?? 0) + n; };
console.log(`| 作品 | ワールド | チェーン | ランタイム | ${kinds.join(" | ")} | 関係する箇所（共有状態の合計） |`);
console.log(`| --- | ---: | ---: | ---: | ${kinds.map(() => "---:").join(" | ")} | ---: |`);
for (const [mapIndex, zipPath] of zips.entries()) {
  const tally: Tally = {};
  const work = mkdtempSync(join(tmpdir(), "je2be-371-"));
  try {
    for (const dir of extractWorlds(new AdmZip(zipPath), work)) {
      add(tally, "worlds");
      const datapacks = collectDatapacks(dir, { mappings, blocksJson: res.blocksJson });
      const prepared = prepareWorldCommands(dir, res, mappings, { datapacks: { schemaVersion: 1, packs: datapacks.packs }, nativeCommands: datapacks.nativeCommands });
      add(tally, "chains", prepared.report.chains.length);
      add(tally, "runtime", prepared.report.chains.filter(c => c.status === "runtime").length);
      for (const hazard of prepared.report.hazards) {
        add(tally, hazard.kind);
        add(tally, "related", hazard.related?.length ?? 0);
        add(reasons, `${hazard.kind}: ${hazard.kind === "command_block_write" ? `${hazard.at.function ? "関数" : "CB"} ${hazard.reason}` : hazard.state?.split(" ")[0] ?? hazard.reason}`);
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  for (const [k, v] of Object.entries(tally)) add(total, k, v);
  console.log(`| ${mapIndex} | ${tally.worlds ?? 0} | ${tally.chains ?? 0} | ${tally.runtime ?? 0} | ${kinds.map(k => tally[k] ?? 0).join(" | ")} | ${tally.related ?? 0} |`);
}
console.log(`| 合計 | ${total.worlds ?? 0} | ${total.chains ?? 0} | ${total.runtime ?? 0} | ${kinds.map(k => total[k] ?? 0).join(" | ")} | ${total.related ?? 0} |`);
console.log("\n| 種類と内訳 | 件数 |\n| --- | ---: |");
for (const [k, v] of Object.entries(reasons).sort(([a], [b]) => a.localeCompare(b))) console.log(`| ${k} | ${v} |`);
