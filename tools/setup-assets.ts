// setup:servers（検証環境）と setup:converter（変換だけ）が共有する取得処理。
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

interface ServersConfig {
  /** Linux x64 の JRE。ほかの環境では利用者の Java を使う（resolveJava） */
  jre: { name: string; url: string; sha256: string };
  java: { version: string; url: string; sha1: string };
  carpet: {
    minecraftVersion: string;
    launcher: { url: string; sha256: string };
    mod: { url: string; sha256: string };
  };
  bedrock: { version: string; url: string };
  chunker: { version: string; url: string; sha256: string };
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const config = JSON.parse(readFileSync(join(root, "tools/servers.json"), "utf8")) as ServersConfig;
export const serversDir = join(root, "servers");
// ダウンロードしたアーカイブは worktree をまたいで共有する
export const cacheDir = process.env.JE2BE_DOWNLOAD_CACHE ?? join(homedir(), ".cache", "je2be");

/** 一時的なネットワーク障害（CIでのタイムアウトなど）に備えて数回やり直す。 */
async function fetchWithRetry(url: string, attempts = 4): Promise<Buffer> {
  for (let i = 1; ; i++) {
    try {
      // minecraft.net はUser-Agentなしの要求を拒否することがある
      const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64)" } });
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (i >= attempts) throw e;
      const wait = 2000 * 2 ** (i - 1);
      console.log(`retry ${i}/${attempts - 1} in ${wait}ms: ${e instanceof Error ? e.message : String(e)}`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

function verifyHash(buf: Buffer, source: string, hash: { algo: "sha1" | "sha256"; value: string }): void {
  const actual = createHash(hash.algo).update(buf).digest("hex");
  if (actual !== hash.value) throw new Error(`${source}: ${hash.algo} mismatch (${actual}, expected ${hash.value})`);
}

export async function download(url: string, dest: string, hash?: { algo: "sha1" | "sha256"; value: string }): Promise<void> {
  if (existsSync(dest)) {
    if (hash) verifyHash(readFileSync(dest), dest, hash);
    return;
  }
  console.log(`download ${url}`);
  const buf = await fetchWithRetry(url);
  if (hash) verifyHash(buf, url, hash);
  mkdirSync(dirname(dest), { recursive: true });
  // 複数のworktreeから同時に取得しても壊れたファイルを残さないよう、書き終えてから置き換える
  const tmp = `${dest}.${process.pid}.tmp`;
  writeFileSync(tmp, buf);
  renameSync(tmp, dest);
}

/** 固定した JRE（Linux x64）を servers/jre に置く。tar は Linux にあるものを使う。 */
export async function installJre(): Promise<string> {
  const jreDir = join(serversDir, "jre");
  const jreStamp = join(jreDir, ".installed");
  if (!existsSync(jreStamp) || readFileSync(jreStamp, "utf8") !== config.jre.name) {
    const archive = join(cacheDir, `${config.jre.name}.tar.gz`);
    await download(config.jre.url, archive, { algo: "sha256", value: config.jre.sha256 });
    rmSync(jreDir, { recursive: true, force: true });
    mkdirSync(jreDir, { recursive: true });
    execFileSync("tar", ["-xzf", archive, "-C", jreDir, "--strip-components=1"]);
    writeFileSync(jreStamp, config.jre.name);
  }
  return jreDir;
}

/** 地形変換器 Chunker の CLI（第三者製。取得は所有者が許可済み、#6） */
export async function installChunker(): Promise<string> {
  const name = `chunker-cli-${config.chunker.version}.jar`;
  const jar = join(serversDir, "tools", name);
  const cached = join(cacheDir, name);
  await download(config.chunker.url, cached, { algo: "sha256", value: config.chunker.sha256 });
  mkdirSync(dirname(jar), { recursive: true });
  if (!existsSync(jar)) copyFileSync(cached, jar);
  return jar;
}

/** 同じ Minecraft 版で Fabric Loader や Carpet が更新された場合も、検証済みの JAR を配置する。 */
export async function installCarpet(
  carpet = config.carpet,
  destination = serversDir,
  cache = cacheDir,
): Promise<string> {
  const directory = join(destination, `java-carpet-${carpet.minecraftVersion}`);
  const jars = [
    { source: carpet.launcher, cached: `fabric-loader-${carpet.launcher.sha256}.jar`, installed: join(directory, "server.jar") },
    { source: carpet.mod, cached: `fabric-carpet-${carpet.mod.sha256}.jar`, installed: join(directory, "mods", "fabric-carpet.jar") },
  ];
  const updates = jars.filter(({ source, installed }) =>
    !existsSync(installed) || createHash("sha256").update(readFileSync(installed)).digest("hex") !== source.sha256);

  // 両方の取得・検証が済んでから、既存の JAR の置き換えを始める。
  for (const { source, cached } of updates) {
    await download(source.url, join(cache, cached), { algo: "sha256", value: source.sha256 });
  }
  for (const { cached, installed } of updates) {
    mkdirSync(dirname(installed), { recursive: true });
    const tmp = `${installed}.${process.pid}.tmp`;
    try {
      copyFileSync(join(cache, cached), tmp);
      renameSync(tmp, installed);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
  return directory;
}

/** 固定版のデータ生成レポート（blocks.json など）の出力先。この下に reports/ ができる */
export const fixedReportsDir = join(serversDir, `reports-${config.java.version}`);
