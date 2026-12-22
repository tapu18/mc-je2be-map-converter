import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { JavaGrammarInstallation, JavaGrammarRelease } from "./java-grammars.ts";
import { resolveJava } from "./java-runtime.ts";
import { JavaValidationRuntimeError, resolveJavaValidationRuntime } from "./validation-runtime.ts";

const servers = "/srv/servers";
const grammars = join(servers, "grammars");
const sha1 = "0".repeat(40);
const sources: JavaGrammarRelease[] = [
  { version: "1.20.4", dataVersion: 3700, packFormat: 26, packMinor: 0, url: "https://example.invalid/1.20.4.jar", sha1, functionDirectory: "functions" },
  { version: "1.21.4", dataVersion: 4189, packFormat: 61, packMinor: 0, url: "https://example.invalid/1.21.4.jar", sha1, functionDirectory: "function" },
  { version: "26.3", dataVersion: 5023, packFormat: 121, packMinor: 0, url: "https://example.invalid/26.3.jar", sha1, functionDirectory: "function" },
];

function installation(source: JavaGrammarRelease): JavaGrammarInstallation {
  return {
    version: source.version, dataVersion: source.dataVersion, packFormat: source.packFormat, packMinor: source.packMinor,
    textFormat: "json", source, java: join(servers, "jre", "bin", "java"),
    serverDirectory: join(grammars, source.version, "server"),
    commandsPath: join(grammars, source.version, "generated", "reports", "commands.json"), commandsSha256: "",
  } as JavaGrammarInstallation;
}

/** 導入済みの版と存在するファイルを与えて解決する。Java は PATH の Java 25 だけがある環境を resolveJava で再現する。 */
function resolve(installed: string[], files: string[], request: { dataVersion?: number; version?: string; java?: string } = {}) {
  const exists = (path: string) => files.includes(path);
  const systemJava = "/usr/lib/jvm/java-25/bin/java";
  return resolveJavaValidationRuntime({
    ...request, servers, grammarDirectory: grammars, sources, fixedVersion: "26.3",
    loadGrammars: (directory) => {
      expect(directory).toBe(grammars);
      return sources.filter(s => installed.includes(s.version)).map(installation);
    },
    resolveJava: (explicit) => resolveJava({
      explicit, servers, platform: "linux", env: { PATH: "/usr/lib/jvm/java-25/bin:/usr/bin" },
      isFile: (path) => path === systemJava || exists(path), majorOf: (java) => java === systemJava ? 25 : undefined,
    }),
    exists,
  });
}

const jar = (version: string) => join(grammars, version, "server", "server.jar");

describe("resolveJavaValidationRuntime", () => {
  it("setup:converter の構成（servers/jre・servers/java-<固定版> なし）でシステム Java 25 と文法サーバーを使う", () => {
    expect(resolve(["26.3"], [jar("26.3")])).toEqual({
      javaVersion: "26.3",
      runtime: { java: "/usr/lib/jvm/java-25/bin/java", serverDirectory: join(grammars, "26.3", "server"), packFormat: 121, packMinor: 0, functionDirectory: "function" },
    });
  });

  it("--java の指定と servers/jre を PATH より優先する", () => {
    expect(resolve(["26.3"], [jar("26.3"), "/opt/java"], { java: "/opt/java" }).runtime.java).toBe("/opt/java");
    const bundled = join(servers, "jre", "bin", "java");
    expect(resolve(["26.3"], [jar("26.3"), bundled]).runtime.java).toBe(bundled);
  });

  it("固定版の文法サーバーがなければ setup:servers の servers/java-<固定版> を使う", () => {
    const fixed = join(servers, "java-26.3");
    expect(resolve([], [join(fixed, "server.jar")]).runtime).toMatchObject({ serverDirectory: fixed, packFormat: 121, functionDirectory: "function" });
  });

  it("--world の DataVersion 3700 では 1.20.4 の pack_format と functions/ を選ぶ", () => {
    expect(resolve(["1.20.4", "26.3"], [jar("1.20.4"), jar("26.3")], { dataVersion: 3700 })).toEqual({
      javaVersion: "1.20.4",
      runtime: { java: "/usr/lib/jvm/java-25/bin/java", serverDirectory: join(grammars, "1.20.4", "server"), packFormat: 26, packMinor: 0, functionDirectory: "functions" },
    });
  });

  it("--version は DataVersion より優先する", () => {
    expect(resolve(["1.21.4"], [jar("1.21.4")], { dataVersion: 3700, version: "1.21.4" })).toMatchObject({ javaVersion: "1.21.4", runtime: { packFormat: 61, functionDirectory: "function" } });
  });

  it("対象版が未導入なら導入コマンドを案内する（旧版は servers/java-<固定版> で代用しない）", () => {
    const run = () => resolve(["26.3"], [jar("26.3"), join(servers, "java-26.3", "server.jar")], { dataVersion: 3700 });
    expect(run).toThrow(JavaValidationRuntimeError);
    expect(run).toThrow("npm run setup:converter -- --accept-mojang-eula 1.20.4");
    expect(run).toThrow("npm run setup:grammars -- 1.20.4");
    // grammar.json はあっても server.jar がない場合も未導入とする
    expect(() => resolve(["1.20.4"], [], { dataVersion: 3700 })).toThrow("--accept-mojang-eula 1.20.4");
    expect(() => resolve([], [])).toThrow(/npm run setup:converter -- --accept-mojang-eula（/);
  });

  it("カタログにない DataVersion・版はエラーにする", () => {
    expect(() => resolve(["26.3"], [jar("26.3")], { dataVersion: 1 })).toThrow("DataVersion 1");
    expect(() => resolve(["26.3"], [jar("26.3")], { version: "9.9" })).toThrow("対応していない Java 版です: 9.9");
  });
});
