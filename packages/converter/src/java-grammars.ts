// 旧 JE のコマンド文法を、固定サーバーから別枠で生成する（#58）。
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import { normalizeCommandTree, textFormatFor, type CommandGrammar, type CommandTreeNode } from "@je2be/core";
import { bundledJava, resolveJava } from "./java-runtime.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
export const grammarRoot = join(root, "servers", "grammars");
const fixed = JSON.parse(readFileSync(join(root, "tools", "servers.json"), "utf8")) as {
  java: Omit<JavaGrammarRelease, "functionDirectory">;
};
export const fixedJavaDataVersion = fixed.java.dataVersion;
export const fixedJavaVersion = fixed.java.version;

/** Reads both argument layouts of commands.json and preserves integer long bounds before JSON.parse can round them. */
export function parseCommandTree(json: string): CommandTreeNode {
  const tree = normalizeCommandTree(JSON.parse(json, (key: string, value: unknown, context?: { source?: string }) => {
    if ((key === "min" || key === "max") && typeof value === "number" && !Number.isSafeInteger(value) && context?.source && /^-?\d+$/.test(context.source)) return BigInt(context.source);
    return value;
  }) as CommandTreeNode);
  const visit = (node: CommandTreeNode): void => {
    if (node.parser !== "brigadier:long" && node.properties) {
      for (const key of ["min", "max"]) if (typeof node.properties[key] === "bigint") node.properties[key] = Number(node.properties[key]);
    }
    for (const child of Object.values(node.children ?? {})) visit(child);
  };
  visit(tree);
  return tree;
}

export interface JavaGrammarSource {
  version: string;
  url: string;
  sha1: string;
  functionDirectory: "function" | "functions";
}

/** カタログに固定した版。文法が未導入でも、ワールドやパックの版と突き合わせられる。値はサーバー配布物の version.json から取る。 */
export interface JavaGrammarRelease extends JavaGrammarSource {
  dataVersion: number;
  packFormat: number;
  packMinor: number;
}

export interface JavaGrammarInstallation extends CommandGrammar {
  source: JavaGrammarSource;
  /** 検証用サーバーを動かす JRE（setup:servers が置く）。変換とデータ生成の Java は resolveJava で決める */
  java: string;
  serverDirectory: string;
  commandsPath: string;
  commandsSha256: string;
  packMinor: number;
}

type GrammarDescriptor = Omit<JavaGrammarInstallation, "java" | "serverDirectory" | "commandsPath">;

function installationFromDescriptor(descriptor: GrammarDescriptor, directory: string): JavaGrammarInstallation {
  // Ignore path fields in old descriptors as well: their original checkout may no longer exist.
  const { java: _java, serverDirectory: _serverDirectory, commandsPath: _commandsPath, ...metadata } = descriptor as JavaGrammarInstallation;
  return {
    ...metadata,
    java: bundledJava(dirname(directory)),
    serverDirectory: join(directory, descriptor.version, "server"),
    commandsPath: join(directory, descriptor.version, "generated", "reports", "commands.json"),
  };
}

function descriptorFromInstallation(installation: JavaGrammarInstallation): GrammarDescriptor {
  const { java: _java, serverDirectory: _serverDirectory, commandsPath: _commandsPath, ...descriptor } = installation;
  return descriptor;
}

function assertSource(source: JavaGrammarSource): void {
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(source.version)) throw new Error("invalid grammar release version");
  if (!/^[0-9a-f]{40}$/.test(source.sha1)) throw new Error("invalid grammar server SHA-1");
  if (typeof source.url !== "string" || !source.url.startsWith("https://")) throw new Error("grammar server URL must use HTTPS");
  if (!["function", "functions"].includes(source.functionDirectory)) throw new Error("invalid function directory");
}

const catalogKeys = ["dataVersion", "packFormat", "packMinor"] as const;

const readCatalog = () => JSON.parse(readFileSync(join(root, "tools", "java-grammars.json"), "utf8")) as { versions: JavaGrammarRelease[]; testOnlyVersions: JavaGrammarRelease[] };

/** 変換の対象の版。 */
export function javaGrammarSources(): JavaGrammarRelease[] {
  const extra = readCatalog();
  const { version, url, sha1, dataVersion, packFormat, packMinor } = fixed.java;
  return validated([...extra.versions, { version, url, sha1, dataVersion, packFormat, packMinor, functionDirectory: "function" }]);
}

/** テストと調査で使える版。変換の対象に、まだ公開していない版（#1670）を加える。変換の経路では使わない。 */
export function testableJavaSources(): JavaGrammarRelease[] {
  return validated([...readCatalog().testOnlyVersions, ...javaGrammarSources()]);
}

let testOnlyInstalled = false;
/** Tests only: the conversion that `run` starts also takes the versions that are not published yet (#1670). */
export function withTestOnlyJava<T>(run: () => T): T {
  testOnlyInstalled = true;
  try { return run(); } finally { testOnlyInstalled = false; }
}

function validated(sources: JavaGrammarRelease[]): JavaGrammarRelease[] {
  for (const source of sources) {
    assertSource(source);
    for (const key of catalogKeys) if (!Number.isSafeInteger(source[key])) throw new Error(`invalid grammar ${key}: ${source.version}`);
  }
  if (new Set(sources.map((s) => s.version)).size !== sources.length) throw new Error("duplicate grammar release version");
  return sources;
}

function sha256(bytes: Uint8Array): string { return createHash("sha256").update(bytes).digest("hex"); }

async function serverArchive(source: JavaGrammarSource): Promise<string> {
  const cache = process.env.JE2BE_GRAMMAR_CACHE ?? join(homedir(), ".cache", "je2be-grammars");
  mkdirSync(cache, { recursive: true });
  const file = join(cache, `${source.sha1}.jar`);
  const fixed = join(root, "servers", `java-${source.version}`, "server.jar");
  if (!existsSync(file) && existsSync(fixed)) copyFileSync(fixed, file);
  if (!existsSync(file)) {
    let bytes: Buffer | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetch(source.url, { signal: AbortSignal.timeout(60_000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}: ${source.url}`);
        bytes = Buffer.from(await response.arrayBuffer());
        break;
      } catch (error) {
        if (attempt === 2) throw error;
        await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
      }
    }
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, bytes!);
    renameSync(temporary, file);
  }
  const actual = createHash("sha1").update(readFileSync(file)).digest("hex");
  if (actual !== source.sha1) throw new Error(`Java ${source.version}: server SHA-1 mismatch`);
  return file;
}

/** サーバー配布物に内包された本体の version.json を読む。 */
export function readServerVersionJson(jar: string): unknown {
  const inner = new AdmZip(jar).getEntries().filter(entry => /^META-INF\/versions\/[^/]+\/[^/]+\.jar$/.test(entry.entryName));
  if (inner.length !== 1) throw new Error(`expected one bundled server jar: ${jar}`);
  const version = new AdmZip(inner[0]!.getData()).getEntry("version.json");
  if (!version) throw new Error(`version.json missing in server jar: ${jar}`);
  return JSON.parse(version.getData().toString("utf8"));
}

/** サーバー配布物の version.json から値を取る。DataVersion を記憶や版の大小から補わない。 */
function versionMetadata(jar: string): { id: string; dataVersion: number; packFormat: number; packMinor: number } {
  const version = readServerVersionJson(jar) as {
    id: string; world_version: number; pack_version: { data?: number; data_major?: number; data_minor?: number };
  };
  const format = version.pack_version.data ?? version.pack_version.data_major;
  if (!Number.isSafeInteger(version.world_version) || !Number.isSafeInteger(format)) throw new Error("invalid server version metadata");
  return { id: version.id, dataVersion: version.world_version, packFormat: format!, packMinor: version.pack_version.data_minor ?? 0 };
}

/** Minecraft EULA への同意を表す環境変数。開発・検証用のスクリプトとテストは自分で設定する（所有者が承認済み）。 */
export const MOJANG_EULA_VARIABLE = "JE2BE_ACCEPT_MOJANG_EULA";
export const mojangEulaAccepted = (env: Record<string, string | undefined> = process.env): boolean => env[MOJANG_EULA_VARIABLE] === "1";

export interface SetupJavaGrammarOptions {
  /** 利用者が Minecraft EULA に同意した。省略時は環境変数 JE2BE_ACCEPT_MOJANG_EULA=1 を見る */
  acceptMojangEula?: boolean;
  /** データ生成に使う Java。省略時は resolveJava で探す */
  java?: string;
}

export async function setupJavaGrammar(source: JavaGrammarSource & Partial<JavaGrammarRelease>, options: SetupJavaGrammarOptions = {}): Promise<JavaGrammarInstallation> {
  assertSource(source);
  const output = join(grammarRoot, source.version);
  const serverDirectory = join(output, "server");
  const descriptor = join(output, "grammar.json");
  // データ生成器は出力先の古いファイルを消すので、サーバーの作業先とは分ける。
  const generated = join(output, "generated");
  const commandsPath = join(generated, "reports", "commands.json");
  if (existsSync(descriptor) && existsSync(commandsPath)) {
    const previous = installationFromDescriptor(JSON.parse(readFileSync(descriptor, "utf8")) as GrammarDescriptor, grammarRoot);
    if (previous.version === source.version && previous.source.sha1 === source.sha1 && previous.source.functionDirectory === source.functionDirectory
      && existsSync(join(serverDirectory, "server.jar"))
      && createHash("sha1").update(readFileSync(join(serverDirectory, "server.jar"))).digest("hex") === source.sha1
      && previous.commandsSha256 === sha256(readFileSync(commandsPath))) {
      writeFileSync(descriptor, JSON.stringify(descriptorFromInstallation(previous), null, 2) + "\n");
      return previous;
    }
  }
  if (!(options.acceptMojangEula ?? mojangEulaAccepted())) {
    throw new Error(`Java ${source.version}: server.jar の取得には Minecraft EULA（https://aka.ms/MinecraftEULA）への同意が必要です。同意する場合は --accept-mojang-eula か ${MOJANG_EULA_VARIABLE}=1 を指定してください`);
  }
  const java = options.java ?? resolveJava();
  const archive = await serverArchive(source);
  mkdirSync(serverDirectory, { recursive: true });
  copyFileSync(archive, join(serverDirectory, "server.jar"));
  writeFileSync(join(serverDirectory, "eula.txt"), "eula=true\n");
  const metadata = versionMetadata(archive);
  if (metadata.id !== source.version) throw new Error(`expected Java ${source.version}, got ${metadata.id}`);
  for (const key of catalogKeys) {
    if (source[key] !== undefined && metadata[key] !== source[key]) throw new Error(`Java ${source.version}: expected ${key} ${source[key]}, got ${metadata[key]}`);
  }
  execFileSync(java, ["-Xmx1G", "-DbundlerMainClass=net.minecraft.data.Main", "-jar", "server.jar", "--reports", "--output", generated], {
    cwd: serverDirectory, stdio: "pipe", timeout: 180_000, maxBuffer: 16 * 1024 * 1024,
  });
  const installation: JavaGrammarInstallation = {
    version: source.version, dataVersion: metadata.dataVersion, packFormat: metadata.packFormat,
    textFormat: textFormatFor(metadata.dataVersion), packMinor: metadata.packMinor,
    source, java: bundledJava(dirname(grammarRoot)), serverDirectory, commandsPath, commandsSha256: sha256(readFileSync(commandsPath)),
  };
  writeFileSync(descriptor, JSON.stringify(descriptorFromInstallation(installation), null, 2) + "\n");
  return installation;
}

export function loadJavaGrammars(directory = grammarRoot): JavaGrammarInstallation[] {
  return (testOnlyInstalled ? testableJavaSources() : javaGrammarSources()).flatMap((source) => {
    const file = join(directory, source.version, "grammar.json");
    if (!existsSync(file)) return [];
    const installation = installationFromDescriptor(JSON.parse(readFileSync(file, "utf8")) as GrammarDescriptor, directory);
    if (installation.version !== source.version || installation.source.sha1 !== source.sha1 || sha256(readFileSync(installation.commandsPath)) !== installation.commandsSha256) throw new Error(`stale/corrupt grammar: ${source.version}`);
    return [installation];
  });
}

export function loadGrammarTree(grammar: JavaGrammarInstallation): CommandTreeNode {
  const bytes = readFileSync(grammar.commandsPath);
  if (sha256(bytes) !== grammar.commandsSha256) throw new Error(`corrupt grammar: ${grammar.version}`);
  return parseCommandTree(bytes.toString("utf8"));
}
