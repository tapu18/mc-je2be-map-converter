// validate:commands が使う Java 検証サーバーを、ワールドの DataVersion（または明示した版）から決める（#1087）。
// 版別の文法サーバー（servers/grammars/<版>）を優先し、固定版だけは setup:servers の servers/java-<版> でもよい。
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fixedJavaVersion, grammarRoot, javaGrammarSources, loadJavaGrammars, type JavaGrammarInstallation, type JavaGrammarRelease } from "./java-grammars.ts";
import { resolveJava } from "./java-runtime.ts";

const serversRoot = fileURLToPath(new URL("../../../servers", import.meta.url));

/** `@je2be/bridge` の JavaSyntaxRuntime と同じ形。 */
export interface JavaValidationRuntime {
  java: string;
  serverDirectory: string;
  packFormat: number;
  packMinor: number;
  functionDirectory: "function" | "functions";
}

export interface ResolveJavaValidationRuntimeOptions {
  /** `--world` の level.dat の DataVersion */
  dataVersion?: number | undefined;
  /** `--version` の明示指定。dataVersion より優先する */
  version?: string | undefined;
  /** `--java` の明示指定 */
  java?: string | undefined;
  servers?: string;
  grammarDirectory?: string;
  sources?: readonly JavaGrammarRelease[];
  fixedVersion?: string;
  loadGrammars?: (directory: string) => JavaGrammarInstallation[];
  resolveJava?: (explicit: string | undefined) => string;
  exists?: (path: string) => boolean;
}

export class JavaValidationRuntimeError extends Error {}

/** 導入コマンドの案内。固定版は setup:converter が常に取得するので版を付けない。 */
function setupHint(version: string, fixedVersion: string): string {
  const suffix = version === fixedVersion ? "" : ` ${version}`;
  return `npm run setup:converter -- --accept-mojang-eula${suffix}（開発環境では npm run setup:grammars -- ${version}）`;
}

export function resolveJavaValidationRuntime(options: ResolveJavaValidationRuntimeOptions = {}): { javaVersion: string; runtime: JavaValidationRuntime } {
  const servers = options.servers ?? serversRoot;
  const grammarDirectory = options.grammarDirectory ?? (options.servers ? join(options.servers, "grammars") : grammarRoot);
  const sources = options.sources ?? javaGrammarSources();
  const fixedVersion = options.fixedVersion ?? fixedJavaVersion;
  const exists = options.exists ?? existsSync;
  const supported = sources.map(s => s.version).join(", ");

  let source: JavaGrammarRelease | undefined;
  if (options.version !== undefined) {
    source = sources.find(s => s.version === options.version);
    if (!source) throw new JavaValidationRuntimeError(`対応していない Java 版です: ${options.version}（対応: ${supported}）`);
  } else if (options.dataVersion !== undefined) {
    source = sources.find(s => s.dataVersion === options.dataVersion);
    if (!source) throw new JavaValidationRuntimeError(`ワールドの DataVersion ${options.dataVersion} に対応する Java 版がありません（対応: ${supported}）。--version で検証する版を指定してください`);
  } else {
    source = sources.find(s => s.version === fixedVersion);
    if (!source) throw new Error(`固定版 ${fixedVersion} がカタログにありません`);
  }

  const installed = (options.loadGrammars ?? loadJavaGrammars)(grammarDirectory).find(g => g.version === source.version);
  let serverDirectory: string | undefined;
  if (installed && exists(join(installed.serverDirectory, "server.jar"))) serverDirectory = installed.serverDirectory;
  else if (source.version === fixedVersion && exists(join(servers, `java-${fixedVersion}`, "server.jar"))) serverDirectory = join(servers, `java-${fixedVersion}`);
  if (!serverDirectory) {
    throw new JavaValidationRuntimeError(`Java ${source.version} の検証サーバーが導入されていません。次で導入してください: ${setupHint(source.version, fixedVersion)}`);
  }
  // 版・pack_format は導入時の version.json から取った値（installed）を優先し、なければカタログの値を使う。
  const java = (options.resolveJava ?? ((explicit) => resolveJava({ explicit, servers })))(options.java);
  return {
    javaVersion: source.version,
    runtime: {
      java, serverDirectory,
      packFormat: installed?.packFormat ?? source.packFormat,
      packMinor: installed?.packMinor ?? source.packMinor,
      functionDirectory: source.functionDirectory,
    },
  };
}
