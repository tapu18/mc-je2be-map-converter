// setup:converter と convert:world を Windows・macOS の CI ランナーで確かめる（#929、.github/workflows/converter-os.yml）。
// 入力は自作の合成ワールドだけを使う。配布マップは使わない。
// 使い方: node tools/converter-smoke.ts world <作るJavaワールド>
//         node tools/converter-smoke.ts missing-java | arguments <出力の記録> | servers | output <変換した.mcworld>
import AdmZip from "adm-zip";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync, gzipSync } from "node:zlib";
import { fixedJavaDataVersion } from "@je2be/converter";
import { nbt, writeNbt, type NbtCompound } from "@je2be/core";
import { config, serversDir } from "./setup-assets.ts";

const { compound, list, string, int, byte, long } = nbt;
const FUNCTION = "smoke:nested/folder/hello";

/** 石の床とコマンドブロック1個、スコア、入れ子のフォルダの関数を持つ、固定版（26.3）の保存形式のワールド。 */
function writeSyntheticWorld(world: string): void {
  if (existsSync(world)) throw new Error(`出力が既にあります: ${world}`);
  const write = (file: string, data: string | Uint8Array): void => {
    const path = join(world, ...file.split("/"));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  };
  const dat = (tag: NbtCompound): Uint8Array => gzipSync(writeNbt({ name: "", tag }, "java"));
  const DataVersion = int(fixedJavaDataVersion);

  write("level.dat", dat(compound({ Data: compound({
    DataVersion, version: int(19133), LevelName: string("converter smoke"), GameType: int(1), initialized: byte(1),
    Time: long(0n), Version: compound({ Id: DataVersion, Name: string(config.java.version), Series: string("main"), Snapshot: byte(0) }),
    DataPacks: compound({ Enabled: list("string", [string("vanilla"), string("file/smoke")]), Disabled: list("string", []) }),
  }) })));
  write("data/minecraft/scoreboard.dat", dat(compound({ DataVersion, data: compound({
    Objectives: list("compound", [compound({ Name: string("t"), CriteriaName: string("dummy"), RenderType: string("integer") })]),
    PlayerScores: list("compound", [compound({ Name: string("kept"), Objective: string("t"), Score: int(42) })]),
  }) })));
  write("datapacks/smoke/pack.mcmeta", JSON.stringify({ pack: { description: "smoke", min_format: 88, max_format: 1000 } }));
  write(`datapacks/smoke/data/smoke/function/${FUNCTION.split(":")[1]}.mcfunction`, "scoreboard players add kept t 1\n");

  // セクション Y=0: 最下段が石、(2, 1, 2) が南向きのコマンドブロック。4bit の添字を 16 個ずつ long に詰める。
  const indices = new Uint8Array(4096);
  indices.fill(1, 0, 256);
  indices[1 * 256 + 2 * 16 + 2] = 2;
  const data = BigInt64Array.from({ length: 256 }, (_, i) =>
    BigInt.asIntN(64, indices.slice(i * 16, i * 16 + 16).reduce((sum, value, j) => sum | BigInt(value) << BigInt(j * 4), 0n)));
  const chunk = compound({
    DataVersion, xPos: int(0), yPos: int(-4), zPos: int(0), Status: string("minecraft:full"), LastUpdate: long(0n), InhabitedTime: long(0n),
    sections: list("compound", [compound({
      Y: byte(0),
      block_states: compound({
        palette: list("compound", [compound({ Name: string("minecraft:air") }), compound({ Name: string("minecraft:stone") }), compound({
          Name: string("minecraft:command_block"), Properties: compound({ conditional: string("false"), facing: string("south") }),
        })]),
        data: { type: "longArray", value: data },
      }),
      biomes: compound({ palette: list("string", [string("minecraft:plains")]) }),
    })]),
    block_entities: list("compound", [compound({
      id: string("minecraft:command_block"), x: int(2), y: int(1), z: int(2), keepPacked: byte(0),
      Command: string(`function ${FUNCTION}`), auto: byte(0), powered: byte(0), conditionMet: byte(0), TrackOutput: byte(1), SuccessCount: int(0),
    })]),
  });
  const payload = deflateSync(writeNbt({ name: "", tag: chunk }, "java"));
  const sectors = Math.ceil((payload.length + 5) / 4096);
  const region = Buffer.alloc((2 + sectors) * 4096);
  region.writeUInt32BE(2 * 256 + sectors, 0);
  region.writeUInt32BE(payload.length + 1, 8192);
  region[8196] = 2; // zlib
  region.set(payload, 8197);
  write("dimensions/minecraft/overworld/region/r.0.0.mca", region);
}

/** 版の足りない Java しかなければ、入手先と --java を案内して終わり、何も取得しない。空の servers/ で実行する。 */
function checkMissingJava(): void {
  assert(!existsSync(serversDir), "servers/ がない状態で実行してください");
  // ランナーに元からある Java 17 を、版が足りない Java として使う
  const old = process.env.JAVA_HOME_17_X64 ?? process.env.JAVA_HOME_17_arm64;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !["PATH", "JAVA_HOME"].includes(key.toUpperCase())));
  const result = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "setup-converter.ts"), "--accept-mojang-eula"], {
    encoding: "utf8", env: { ...env, PATH: "", ...(old && { JAVA_HOME: old }) },
  });
  console.log(result.stderr);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /adoptium\.net.*--java/);
  if (old) assert.match(result.stderr, /使えなかった Java: .*（Java 17）/);
  assert(!existsSync(serversDir), "Java がないのに資材を取得した");
}

/** `npm run setup:converter -- --accept-mojang-eula --java argument-probe` の出力から、引数が届いたかを見る。 */
function checkArguments(file: string): void {
  // Windows PowerShell 5.1 は UTF-16 で書き、日本語も化けるので ASCII の部分だけを見る
  const output = readFileSync(file, "utf8").replaceAll("\0", "");
  console.log(output);
  assert.match(output, /argument-probe/);
  assert.doesNotMatch(output, /aka\.ms\/MinecraftEULA/, "--accept-mojang-eula が届いていない");
  assert.doesNotMatch(output, /1\.20\.4/, "--java の値が版の指定として届いた");
}

/** 変換に要る資材だけがあり、BDS・Fabric・Carpet・JRE がないこと。 */
function checkServers(): void {
  const entries = readdirSync(serversDir).sort();
  console.log(`servers/: ${entries.join(", ")}`);
  assert.deepEqual(entries, ["geyser-source", "grammars", "mappings", `reports-${config.java.version}`, "tools"]);
  assert.deepEqual(readdirSync(join(serversDir, "tools")), [`chunker-cli-${config.chunker.version}.jar`]);
  // データ生成の結果には red_carpet.json などもあるので、carpet・fabric は JAR だけを見る
  const unwanted = readdirSync(serversDir, { recursive: true, encoding: "utf8" }).filter(path => /bedrock[-_]server|(carpet|fabric)[^/\\]*\.jar$/i.test(path));
  assert.deepEqual(unwanted, []);
}

/** 変換結果のアーカイブとレポートに、合成ワールドの中身が残っていること。 */
function checkOutput(output: string): void {
  const archive = new AdmZip(output);
  const names = archive.getEntries().map(entry => entry.entryName);
  console.log(names.join("\n"));
  for (const name of ["level.dat", "world_behavior_packs.json", "behavior_packs/je2be_init/manifest.json"]) assert(names.includes(name), `${name} がない`);
  assert(names.some(name => name.startsWith("db/")), "db/ がない");
  assert(names.every(name => !name.includes("\\")), "ZIP のパスに \\ がある");
  const scripts = archive.getEntries().filter(entry => entry.entryName.startsWith("behavior_packs/je2be_init/scripts/"));
  assert(scripts.some(entry => entry.getData().toString("utf8").includes(FUNCTION)), `${FUNCTION} がパックにない`);
  const report = JSON.parse(readFileSync(`${output}.report.json`, "utf8")) as {
    status: string; scores: { objectives: number; participants: number }; datapacks: { diagnostics: unknown[] }; commands: { commandBlocks: unknown[] };
  };
  console.log(JSON.stringify({ status: report.status, scores: report.scores, datapacks: report.datapacks }, null, 2));
  assert.equal(report.status, "partial");
  assert.deepEqual([report.scores.objectives, report.scores.participants], [1, 1]);
  assert.deepEqual(report.datapacks.diagnostics, []);
  assert.equal(report.commands.commandBlocks.length, 1);
  assert(readFileSync(`${output}.report.md`, "utf8").length > 0);
}

const [mode, path] = process.argv.slice(2);
if (mode === "world" && path) writeSyntheticWorld(path);
else if (mode === "missing-java") checkMissingJava();
else if (mode === "arguments" && path) checkArguments(path);
else if (mode === "servers") checkServers();
else if (mode === "output" && path) checkOutput(path);
else throw new Error("usage: converter-smoke.ts world <dir> | missing-java | arguments <file> | servers | output <file.mcworld>");
console.log(`ok: ${mode}`);
