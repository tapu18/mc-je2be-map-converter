// 対応済みの関数を BE 側の実装に置き換えて変換する（#1495 の計測用）。
// 製品の `convert --rewrites` は、要対応の警告と、書き直す前の照合の失敗を求めるので、対応済みの関数を受け付けない。
//
//   node poc/tier3-performance/convert.ts --world <Javaワールド> --pack <パック名> --script <実装.ts> --functions <ID,…> [--helpers <{関数ID: 行の配列} の JSON>] --out <新しいディレクトリ>
//
// 出力は npm run profile:tick -- --converted <out> で測る。変換レポートは <out>.report.json に書く。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { compileBedrockRewrite, convertWorld, JavaWorld } from "../../packages/converter/src/index.ts";
import { loadJavaGrammars } from "../../packages/converter/src/java-grammars.ts";
import { copyWorldTree } from "../../packages/converter/src/world-copy.ts";
import { paths, repoRoot } from "../../packages/bridge/src/paths.ts";

const { values } = parseArgs({ options: { world: { type: "string" }, pack: { type: "string" }, script: { type: "string" }, functions: { type: "string" }, helpers: { type: "string" }, out: { type: "string" } } });
const { world, pack, script, out } = values, functions = values.functions?.split(",") ?? [];
if (!world || !pack || !script || !functions.length || !out) throw new Error("--world、--pack、--script、--functions、--out が要ります");
if (existsSync(out)) throw new Error(`出力先がすでにあります: ${out}`);
const { chunker } = JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as { chunker: { version: string } };
const dataVersion = new JavaWorld(world).dataVersion(), grammar = loadJavaGrammars().find(one => one.dataVersion === dataVersion);
if (!grammar) throw new Error(`DataVersion ${dataVersion} の文法がありません（npm run setup:grammars -- <版>）`);
const helpers = values.helpers ? JSON.parse(readFileSync(values.helpers, "utf8")) as Record<string, string[]> : {};
const code = compileBedrockRewrite(readFileSync(script, "utf8"), functions);
const work = mkdtempSync(join(tmpdir(), "je2be-tier3-performance-"));
try {
  const copy = join(work, "java");
  copyWorldTree(resolve(world), copy);
  const fileOf = (id: string) => join(copy, "datapacks", pack, "data", id.split(":")[0]!, grammar.source.functionDirectory, `${id.split(":")[1]}.mcfunction`);
  for (const id of functions) if (!existsSync(fileOf(id))) throw new Error(`関数がありません: ${id}`);
  for (const id of Object.keys(helpers)) if (existsSync(fileOf(id))) throw new Error(`同じ名前の関数があります: ${id}`);
  for (const [id, lines] of [...functions.map(id => [id, []] as const), ...Object.entries(helpers)]) {
    mkdirSync(dirname(fileOf(id)), { recursive: true });
    writeFileSync(fileOf(id), lines.map(line => line + "\n").join(""));
  }
  const report = convertWorld(copy, resolve(out), {
    java: paths.java, chunkerJar: join(paths.servers, "tools", `chunker-cli-${chunker.version}.jar`), ownedInput: true,
    rewrite: { commandsJson: grammar.commandsPath, blocksJson: paths.blocksReport, mappingsJson: paths.mappings },
    bedrockRewrites: [{ id: "performance", functions, code }],
  });
  writeFileSync(`${out}.report.json`, JSON.stringify(report, null, 2) + "\n");
} finally { rmSync(work, { recursive: true, force: true }); }
