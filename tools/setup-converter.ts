// 変換（convert:world）に必要な資材だけを servers/ に用意する。BDS・Fabric・Carpet は取得しない（#731）。
// 使い方: npm run setup:converter -- --accept-mojang-eula [--java <java のパス>] [変換するワールドの Java 版 ...]
import { cpSync, existsSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  bundledJava, fetchGeyserSources, generateGeyserMappings, javaGrammarSources, javaMajor, MOJANG_EULA_VARIABLE, mojangEulaAccepted,
  REQUIRED_JAVA_MAJOR, resolveJava, setupJavaGrammar,
} from "@je2be/converter";
import { config, fixedReportsDir, installChunker, installJre, serversDir } from "./setup-assets.ts";

/** Linux x64 で対応版の Java がなければ、固定した JRE を取得する。ほかの環境では resolveJava のエラーで入手先を案内する。 */
async function findJava(explicit: string | undefined): Promise<string> {
  let java: string;
  try {
    java = resolveJava({ explicit });
  } catch (error) {
    if (explicit !== undefined || process.platform !== "linux" || process.arch !== "x64") throw error;
    await installJre();
    java = bundledJava(serversDir);
  }
  const major = javaMajor(java);
  if (major === undefined || major < REQUIRED_JAVA_MAJOR) {
    throw new Error(`${java} は使えません（${major === undefined ? "版を確認できない" : `Java ${major}`}）。Java ${REQUIRED_JAVA_MAJOR} 以上が必要です`);
  }
  return java;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { "accept-mojang-eula": { type: "boolean", default: false }, java: { type: "string" } },
  });
  const sources = javaGrammarSources();
  const unknown = positionals.filter(version => !sources.some(source => source.version === version));
  if (unknown.length) throw new Error(`対応していない Java 版です: ${unknown.join(", ")}（対応: ${sources.map(source => source.version).join(", ")}）`);
  if (!values["accept-mojang-eula"] && !mojangEulaAccepted()) {
    throw new Error(`変換には Mojang が配布する server.jar から生成するデータを使います。
Minecraft EULA（https://aka.ms/MinecraftEULA）を読み、同意する場合は次のように実行してください。

  npm run setup:converter -- --accept-mojang-eula

環境変数 ${MOJANG_EULA_VARIABLE}=1 でも同意を示せます。同意なしでは何も取得しません。`);
  }

  const java = await findJava(values.java);
  const chunker = await installChunker();
  // 固定版は対応表と既定のブロック状態に必ず使う。旧版のワールドにはその版の文法も要る。
  const versions = new Set([config.java.version, ...positionals]);
  for (const source of sources.filter(source => versions.has(source.version))) {
    console.log(`Java ${source.version} のデータを用意`);
    const grammar = await setupJavaGrammar(source, { acceptMojangEula: true, java });
    if (source.version === config.java.version && !existsSync(join(fixedReportsDir, "reports", "blocks.json"))) {
      // 途中で止まっても欠けたレポートを残さないよう、写し終えてから置き換える
      const staged = `${fixedReportsDir}.${process.pid}.tmp`;
      cpSync(dirname(grammar.commandsPath), join(staged, "reports"), { recursive: true });
      rmSync(fixedReportsDir, { recursive: true, force: true });
      renameSync(staged, fixedReportsDir);
    }
  }
  const mappings = join(serversDir, "mappings");
  const geyser = join(serversDir, "geyser-source");
  await fetchGeyserSources(geyser);
  generateGeyserMappings(geyser, join(fixedReportsDir, "reports", "blocks.json"), mappings);

  console.log(`ok: Java ${java}\nok: ${chunker}\nok: ${fixedReportsDir}\nok: ${mappings}\nok: 変換できるワールドの版: ${[...versions].join(", ")}`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
