import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bundledJava, javaMajor, JavaNotFoundError, parseJavaMajor, resolveJava, type ResolveJavaOptions } from "./java-runtime.ts";

const servers = "/repo/servers";
/** 実在するファイルと版を表で与え、どの OS でも両方の OS の探し方を確かめる。 */
const resolve = (files: Record<string, number | undefined>, options: ResolveJavaOptions) =>
  resolveJava({ servers, env: {}, isFile: path => Object.hasOwn(files, path), majorOf: path => files[path], ...options });

describe("Java の場所", () => {
  it("--java、servers/jre、JAVA_HOME、PATH の順に選ぶ", () => {
    const bundled = bundledJava(servers, "linux");
    const files: Record<string, number> = { "/custom/java": 25, [bundled]: 25, "/home-jdk/bin/java": 25, "/usr/bin/java": 25 };
    const options = { platform: "linux", env: { JAVA_HOME: "/home-jdk", PATH: "/empty:/usr/bin" } } as const;
    expect(resolve(files, { ...options, explicit: "/custom/java" })).toBe("/custom/java");
    expect(resolve(files, options)).toBe(bundled);
    delete files[bundled];
    expect(resolve(files, options)).toBe("/home-jdk/bin/java");
    delete files["/home-jdk/bin/java"];
    expect(resolve(files, options)).toBe("/usr/bin/java");
  });

  it("--java が存在しなければ、ほかの Java で代用しない", () => {
    expect(() => resolve({ "/usr/bin/java": 25 }, { platform: "linux", env: { PATH: "/usr/bin" }, explicit: "/missing/java" })).toThrow(/必要な資材がありません.*\/missing\/java/);
  });

  it("win32 では java.exe を使う", () => {
    const bundled = bundledJava(servers, "win32");
    expect(bundled).toMatch(/java\.exe$/);
    expect(resolve({ [bundled]: 25 }, { platform: "win32" })).toBe(bundled);
    // Linux 用の JRE が置かれていても win32 では選ばない
    expect(() => resolve({ [bundledJava(servers, "linux")]: 25 }, { platform: "win32" })).toThrow(JavaNotFoundError);
  });

  it("win32 の JAVA_HOME と PATH（Path という名前、; 区切り、引用符付き）を読む", () => {
    const home = "C:\\Program Files\\Eclipse Adoptium\\jre-25";
    const onPath = "D:\\tools\\java\\bin\\java.exe";
    const env = { java_home: home, Path: 'C:\\Windows\\system32;"D:\\tools\\java\\bin"' };
    expect(resolve({ [`${home}\\bin\\java.exe`]: 25, [onPath]: 25 }, { platform: "win32", env })).toBe(`${home}\\bin\\java.exe`);
    expect(resolve({ [onPath]: 26 }, { platform: "win32", env })).toBe(onPath);
  });

  it("古い Java と版を確認できない Java を飛ばし、後ろの対応版を使う", () => {
    const env = { JAVA_HOME: "/jdk21", PATH: "/stub:/jdk25" };
    const files = { "/jdk21/bin/java": 21, "/stub/java": undefined, "/jdk25/java": 25 };
    expect(resolve(files, { platform: "darwin", env })).toBe("/jdk25/java");
    expect(() => resolve({ "/jdk21/bin/java": 21, "/stub/java": undefined }, { platform: "darwin", env }))
      .toThrow(/Java 25 以上が見つかりません.*\/jdk21\/bin\/java（Java 21）.*\/stub\/java（版を確認できない）.*--java/);
  });

  it("PATH の空・相対の項目を使わない", () => {
    expect(() => resolve({ java: 25, "bin/java": 25 }, { platform: "linux", env: { PATH: ":bin:." } })).toThrow(JavaNotFoundError);
  });
});

it("java -version の出力からメジャー版を読む", () => {
  expect(parseJavaMajor('openjdk version "25.0.5" 2026-10-20\nOpenJDK Runtime Environment')).toBe(25);
  expect(parseJavaMajor('openjdk version "26-ea" 2026-03-17')).toBe(26);
  expect(parseJavaMajor('java version "1.8.0_392"')).toBe(8);
  expect(parseJavaMajor("Unable to locate a Java Runtime.")).toBeUndefined();
});

it("起動できないファイルの版は不明とする", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-java-"));
  try {
    writeFileSync(join(dir, "java"), "not executable");
    expect(javaMajor(join(dir, "java"))).toBeUndefined();
    expect(javaMajor(join(dir, "missing"))).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
