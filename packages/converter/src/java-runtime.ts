// 変換で使う Java（Chunker と Java 版のデータ生成を動かす）の場所を決める（#731）。
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";

const serversRoot = fileURLToPath(new URL("../../../servers", import.meta.url));

/** 固定版の Java サーバー（26.3）のデータ生成に必要な版。setup:servers が取得する JRE と同じ。 */
export const REQUIRED_JAVA_MAJOR = 25;

const executable = (platform: NodeJS.Platform): string => platform === "win32" ? "java.exe" : "java";

/** setup:servers / setup:converter が JRE を置く場所。存在は確かめない。 */
export function bundledJava(servers: string = serversRoot, platform: NodeJS.Platform = process.platform): string {
  return join(servers, "jre", "bin", executable(platform));
}

/** `java -version` の出力からメジャー版を読む。`1.8.0_392` は 8 とする。 */
export function parseJavaMajor(output: string): number | undefined {
  const match = /\bversion "(\d+)(?:\.(\d+))?/.exec(output);
  if (!match) return undefined;
  return Number(match[1] === "1" && match[2] ? match[2] : match[1]);
}

/** 起動できない実行ファイルや Java でないものは undefined。macOS の /usr/bin/java は Java がなければ失敗する。 */
export function javaMajor(java: string): number | undefined {
  const result = spawnSync(java, ["-version"], { encoding: "utf8", timeout: 30_000, windowsHide: true });
  return result.status === 0 ? parseJavaMajor(`${result.stderr}\n${result.stdout}`) : undefined;
}

function isFile(path: string): boolean {
  try { return statSync(path).isFile(); } catch { return false; }
}

export interface ResolveJavaOptions {
  /** `--java` の指定。あれば版を調べずにそのまま使う */
  explicit?: string | undefined;
  servers?: string;
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  isFile?: (path: string) => boolean;
  majorOf?: (java: string) => number | undefined;
}

export class JavaNotFoundError extends Error {}

/** `--java` → `servers/jre` → `JAVA_HOME` → `PATH` の順に探す。利用者の環境の Java は版が足りるものだけを使う。 */
export function resolveJava(options: ResolveJavaOptions = {}): string {
  const { explicit, servers = serversRoot, platform = process.platform, env = process.env, majorOf = javaMajor } = options;
  const exists = options.isFile ?? isFile;
  if (explicit !== undefined) {
    if (!exists(explicit)) throw new JavaNotFoundError(`必要な資材がありません: --java で指定した ${explicit} がファイルではありません`);
    return explicit;
  }
  const bundled = bundledJava(servers, platform);
  if (exists(bundled)) return bundled;

  const path = platform === "win32" ? win32 : posix;
  // Windows の環境変数名は大文字と小文字を区別しない（実際の名前は Path のことが多い）。
  const variable = (name: string): string | undefined => platform === "win32"
    ? Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1]
    : env[name];
  const unquote = (value: string): string => platform === "win32" ? value.replace(/^"(.*)"$/, "$1") : value;
  const home = unquote(variable("JAVA_HOME") ?? "");
  const directories = [
    ...(home ? [path.join(home, "bin")] : []),
    ...(variable("PATH") ?? "").split(path.delimiter).map(unquote),
  ];
  const rejected: string[] = [];
  // 空や相対の項目はカレントディレクトリの実行ファイルを拾うので使わない。
  for (const java of new Set(directories.filter(directory => path.isAbsolute(directory)).map(directory => path.join(directory, executable(platform))))) {
    if (!exists(java)) continue;
    const major = majorOf(java);
    if (major !== undefined && major >= REQUIRED_JAVA_MAJOR) return java;
    rejected.push(`${java}（${major === undefined ? "版を確認できない" : `Java ${major}`}）`);
  }
  throw new JavaNotFoundError(`必要な資材がありません: Java ${REQUIRED_JAVA_MAJOR} 以上が見つかりません。`
    + (rejected.length ? `使えなかった Java: ${rejected.join("、")}。` : "")
    + `https://adoptium.net/temurin/releases/?version=${REQUIRED_JAVA_MAJOR} などから入れて JAVA_HOME か PATH に設定するか、--java <java のパス> で指定してください`);
}
