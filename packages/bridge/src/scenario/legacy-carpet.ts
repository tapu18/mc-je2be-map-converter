// 作品の版の Java で試験プレイヤーを使うシナリオ用の Fabric + Carpet（#1630）。固定版は tools/setup-assets.ts が用意する。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { mojangEulaAccepted } from "@je2be/converter";
import { paths } from "../paths.ts";
import { legacyCarpetSources, legacyCarpetVersions } from "./legacy-carpet-versions.ts";


const sha256 = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");

/** 検証済みの JAR を返す。取得したものは worktree をまたいで共有する */
async function fetchJar({ url, sha256: expected }: { url: string; sha256: string }): Promise<Uint8Array> {
  const cached = join(process.env.JE2BE_DOWNLOAD_CACHE ?? join(homedir(), ".cache", "je2be"), `legacy-carpet-${expected}.jar`);
  if (existsSync(cached)) {
    const data = readFileSync(cached);
    if (sha256(data) === expected) return data;
  }
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
      const data = new Uint8Array(await response.arrayBuffer());
      if (sha256(data) !== expected) throw new Error(`${url}: sha256 mismatch (${sha256(data)}, expected ${expected})`);
      writeReplacing(cached, data);
      return data;
    } catch (e) {
      if (attempt >= 4) throw e;
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
    }
  }
}

function writeReplacing(path: string, data: Uint8Array | string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

/** servers/java-carpet-<版> を用意する。Minecraft とライブラリは Fabric が初回起動で取得する */
export async function setupLegacyCarpet(version: string): Promise<string> {
  const source = legacyCarpetSources[version];
  if (!source) throw new Error(`Java ${version} の試験プレイヤーは使えない（legacy-carpet.json にあるのは ${legacyCarpetVersions.join("、")}）`);
  if (!mojangEulaAccepted()) throw new Error("旧版の Java サーバーの取得には Minecraft EULA への同意が必要（JE2BE_ACCEPT_MOJANG_EULA=1）");
  const directory = join(paths.servers, `java-carpet-${version}`);
  for (const [jar, target] of [[source.launcher, "server.jar"], [source.mod, "mods/fabric-carpet.jar"]] as const) {
    const installed = join(directory, target);
    if (!existsSync(installed) || sha256(readFileSync(installed)) !== jar.sha256) writeReplacing(installed, await fetchJar(jar));
  }
  writeFileSync(join(directory, "eula.txt"), "eula=true\n");
  return directory;
}
