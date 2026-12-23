// setup:converter と convert:world を Windows・macOS の CI ランナーで確かめる（#929、.github/workflows/converter-os.yml）。
// 入力は自作の合成ワールドだけを使う。配布マップは使わない。
// 使い方: node tools/converter-smoke.ts world <作るJavaワールド> [tier3]
//         node tools/converter-smoke.ts zip <Javaワールド> <作る配布ZIP> | rewrites <作る書き直しのディレクトリ>
//         node tools/converter-smoke.ts missing-java | arguments <出力の記録> | servers | output <変換した.mcworld> [tier3]
import AdmZip from "adm-zip";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync, gzipSync } from "node:zlib";
import { fixedJavaDataVersion } from "@je2be/converter";
import { nbt, writeNbt, type NbtCompound } from "@je2be/core";
import { config, serversDir } from "./setup-assets.ts";

const { compound, list, string, int, byte, long } = nbt;
const FUNCTION = "smoke:nested/folder/hello";
/** tier3 のワールドにだけある、変換できない関数。書き直しの束が BE 側の実装（#1152）で置き換える。 */
const BEDROCK_FUNCTION = "smoke:bedrock";
const BEDROCK_BODY = "team add smoke\n";
/** 変換できない関数の要対応の警告。書き直しの束は、解消する警告をこの形で挙げる。 */
const BEDROCK_PATH = `data/smoke/function/${BEDROCK_FUNCTION.split(":")[1]}.mcfunction`;
const BEDROCK_WARNING = { code: "DP_NATIVE_UNSUPPORTED", where: `smoke ${BEDROCK_PATH}:1（6〜14 文字目）` };

/**
 * 石の床とコマンドブロック1個、スコア、入れ子のフォルダの関数を持つ、固定版（26.3）の保存形式のワールド。
 * tier3 では、BE 側の実装で置き換える変換できない関数も入れる。
 */
function writeSyntheticWorld(world: string, tier3 = false): void {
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
  if (tier3) write(`datapacks/smoke/${BEDROCK_PATH}`, BEDROCK_BODY);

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

/** 「配布ワールド_ソ」の CP932。ソの2バイト目は \ と同じ 0x5C になる。 */
const CP932_FOLDER = Buffer.from([0x94, 0x7a, 0x95, 0x7a, 0x83, 0x8f, 0x81, 0x5b, 0x83, 0x8b, 0x83, 0x68, 0x5f, 0x83, 0x5c]);

/**
 * 日本語の Windows で作った配布 ZIP を真似て、ワールドを CP932 の名前のフォルダの下の入れ子に、UTF-8 フラグなしで \ 区切りで包む（#911・#1174）。
 * adm-zip は名前の \ を / に置き換え、CP932 の2バイト目まで壊すので、無圧縮の ZIP を直接書く。
 */
function writeDistributionZip(world: string, zip: string): void {
  if (existsSync(zip)) throw new Error(`出力が既にあります: ${zip}`);
  const files = readdirSync(world, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name)).sort();
  const entries = [
    { name: Buffer.concat([CP932_FOLDER, Buffer.from("\\readme.txt")]), data: Buffer.from("smoke\r\n") },
    ...files.map(file => ({
      name: Buffer.concat([CP932_FOLDER, Buffer.from(`\\smoke world\\${relative(world, file).split(sep).join("\\")}`)]),
      data: readFileSync(file),
    })),
  ];
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4); // version needed; flags 0 (no UTF-8), method 0 (stored), time 0
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    header.copy(central, 6, 4, 30); // version needed .. name length; extra and comment lengths stay 0
    central.writeUInt32LE(offset, 42);
    locals.push(header, name, data);
    centrals.push(central, name);
    offset += header.length + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  mkdirSync(dirname(zip), { recursive: true });
  writeFileSync(zip, Buffer.concat([...locals, directory, end]));
}

const sha256 = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");
const BEDROCK_SCRIPT = `import type { Rewrite } from "silkport";
import { world } from "@minecraft/server";

// team の代わりに、プレイヤーの数をスコアに書く。
export default {
  functions: {
    "${BEDROCK_FUNCTION}"(call) {
      call.scores.set("#players", "t", world.getPlayers().length);
      return 1;
    },
  },
} satisfies Rewrite;
`;

/**
 * tier3 のワールドの変換できない関数を、BE 側の TypeScript 実装（kind: "bedrock"）で置き換える書き直しの束（design.md 5.12）。
 * 変換器はこれを型検査してバンドルする。検証の記録は形だけで、ハッシュは変換器の計算と同じ形で求める。
 */
function writeRewriteBundle(bundle: string): void {
  if (existsSync(bundle)) throw new Error(`出力が既にあります: ${bundle}`);
  const script = "bedrock/smoke.ts";
  const files = [{ path: `packs/smoke/${BEDROCK_PATH}`, originalSha256: sha256(BEDROCK_BODY), sha256: null }];
  const digest = sha256(JSON.stringify(["bedrock", "smoke", [BEDROCK_FUNCTION], files.map(f => [f.path, f.originalSha256]), script, sha256(BEDROCK_SCRIPT)]));
  const rewrite = {
    id: "smoke-bedrock", status: "adopted", summary: "team を BE 側の実装で置き換える", differences: [],
    target: { kind: "bedrock", pack: "smoke", functions: [BEDROCK_FUNCTION], script },
    warnings: [{ code: BEDROCK_WARNING.code, where: BEDROCK_WARNING.where }],
    files, script: { path: script, sha256: sha256(BEDROCK_SCRIPT) },
    verification: { scenario: "converter-smoke", failedBefore: true, java: "reference", bedrock: "passed", runs: 3, converter: "converter-smoke", sha256: digest },
  };
  mkdirSync(join(bundle, "bedrock"), { recursive: true });
  writeFileSync(join(bundle, script), BEDROCK_SCRIPT);
  writeFileSync(join(bundle, "rewrites.json"), JSON.stringify({ schemaVersion: 1, rewrites: [rewrite] }, null, 2));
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

/**
 * 変換結果のアーカイブとレポートに、合成ワールドの中身が残っていること。
 * tier3 では、書き直しの束が採用され、BE 側の実装がパックに入り、変換できない関数の警告が消えていること。
 */
function checkOutput(output: string, tier3 = false): void {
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
    rewrites?: { id: string; status: string; reason: string }[]; warnings: { code: string; severity: string; where: string }[];
  };
  console.log(JSON.stringify({ status: report.status, scores: report.scores, datapacks: report.datapacks, rewrites: report.rewrites }, null, 2));
  if (tier3) {
    assert.deepEqual(report.rewrites?.map(({ id, status }) => [id, status]), [["smoke-bedrock", "adopted"]], String(report.rewrites?.[0]?.reason));
    assert(scripts.some(entry => entry.getData().toString("utf8").includes("#players")), "BE 側の実装がパックにない");
    assert.deepEqual(report.warnings.filter(w => w.severity === "action"), []);
    assert(report.warnings.some(w => w.code === "TIER3_BEDROCK_IMPLEMENTATION"), "BE 側の実装の警告がない");
  } else assert.equal(report.rewrites, undefined);
  assert.equal(report.status, "partial");
  assert.deepEqual([report.scores.objectives, report.scores.participants], [1, 1]);
  assert.deepEqual(report.datapacks.diagnostics, []);
  assert.equal(report.commands.commandBlocks.length, 1);
  assert(readFileSync(`${output}.report.md`, "utf8").length > 0);
}

const [mode, path, extra] = process.argv.slice(2);
if (mode === "world" && path && (extra === undefined || extra === "tier3")) writeSyntheticWorld(path, extra === "tier3");
else if (mode === "zip" && path && extra) writeDistributionZip(path, extra);
else if (mode === "rewrites" && path) writeRewriteBundle(path);
else if (mode === "missing-java") checkMissingJava();
else if (mode === "arguments" && path) checkArguments(path);
else if (mode === "servers") checkServers();
else if (mode === "output" && path && (extra === undefined || extra === "tier3")) checkOutput(path, extra === "tier3");
else throw new Error("usage: converter-smoke.ts world <dir> [tier3] | zip <dir> <file.zip> | rewrites <dir> | missing-java | arguments <file> | servers | output <file.mcworld> [tier3]");
console.log(`ok: ${mode}`);
