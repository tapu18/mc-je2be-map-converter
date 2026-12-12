// 検証用のJava版サーバー、BDS、Java実行環境を servers/ に取得する。変換だけなら setup:converter を使う。
// 実行すると Minecraft EULA（https://aka.ms/MinecraftEULA）に同意したものとして eula.txt を書く。
// 使い方: npm run setup:servers
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AdmZip from "adm-zip";
import { bundledJava } from "@je2be/converter";
import { cacheDir, config, download, fixedReportsDir, installChunker, installJre, serversDir } from "./setup-assets.ts";

async function main(): Promise<void> {
  const jreDir = await installJre();

  const javaDir = join(serversDir, `java-${config.java.version}`);
  const jar = join(cacheDir, `server-${config.java.version}.jar`);
  await download(config.java.url, jar, { algo: "sha1", value: config.java.sha1 });
  mkdirSync(javaDir, { recursive: true });
  if (!existsSync(join(javaDir, "server.jar"))) copyFileSync(jar, join(javaDir, "server.jar"));
  writeFileSync(join(javaDir, "eula.txt"), "eula=true\n");

  // データ生成のレポート（commands.json、blocks.json、registries.json）。ブロックの既定の状態などに使う。
  // Mojang のデータなのでリポジトリには含めず、ここで作る
  const reportsDir = fixedReportsDir;
  if (!existsSync(join(reportsDir, "reports", "blocks.json"))) {
    console.log("generate reports");
    execFileSync(bundledJava(serversDir), ["-DbundlerMainClass=net.minecraft.data.Main", "-jar", "server.jar", "--reports", "--output", reportsDir], {
      cwd: javaDir,
      stdio: "ignore",
    });
  }

  const bdsDir = join(serversDir, `bedrock-${config.bedrock.version}`);
  if (!existsSync(join(bdsDir, "bedrock_server"))) {
    const archive = join(cacheDir, `bedrock-server-${config.bedrock.version}.zip`);
    await download(config.bedrock.url, archive);
    rmSync(bdsDir, { recursive: true, force: true });
    mkdirSync(bdsDir, { recursive: true });
    // 実行権限（bedrock_server）を残す
    new AdmZip(archive).extractAllTo(bdsDir, true, true);
  }

  const chunkerJar = await installChunker();

  // 操作検証用。Fabric は初回起動時に固定版の Minecraft とライブラリを揃える。
  const carpetDir = join(serversDir, `java-carpet-${config.carpet.minecraftVersion}`);
  const { launcher, mod } = config.carpet;
  await download(launcher.url, join(carpetDir, "server.jar"), { algo: "sha256", value: launcher.sha256 });
  await download(mod.url, join(carpetDir, "mods", "fabric-carpet.jar"), { algo: "sha256", value: mod.sha256 });
  writeFileSync(join(carpetDir, "eula.txt"), "eula=true\n");

  console.log(`ok: ${jreDir}\nok: ${javaDir}\nok: ${bdsDir}\nok: ${chunkerJar}\nok: ${reportsDir}\nok: ${carpetDir}`);
}

await main();
