import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nbt, writeBedrockLevelDat, writeNbt } from "@je2be/core";
import { gzipSync } from "node:zlib";
import { chunkerHeapArgs, runChunker } from "./chunker-process.ts";
import { convertWorld } from "./convert.ts";

describe("chunkerHeapArgs (#945)", () => {
  it("指定がなければ既定のヒープ上限を付ける", () => {
    expect(chunkerHeapArgs({})).toEqual(["-Xmx2G"]);
    expect(chunkerHeapArgs({ JAVA_TOOL_OPTIONS: "-Dfile.encoding=UTF-8" })).toEqual(["-Xmx2G"]);
  });
  it.each([
    ["JAVA_TOOL_OPTIONS", "-Xmx4g"], ["JDK_JAVA_OPTIONS", "-XX:MaxRAMPercentage=50"], ["_JAVA_OPTIONS", "-Dx=y -XX:MaxHeapSize=4g"],
  ])("%s の指定があれば上書きしない", (name, value) => {
    expect(chunkerHeapArgs({ [name]: value })).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")("Chunker の実行（#945）", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "je2be-chunker-test-"));
    for (const name of ["JAVA_TOOL_OPTIONS", "JDK_JAVA_OPTIONS", "_JAVA_OPTIONS"]) vi.stubEnv(name, "");
    vi.stubEnv("TMPDIR", dir);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  /** java の代わりに動く Node のスクリプト。argv は java に渡る引数。 */
  const fakeJava = (body: string): string => {
    const file = join(dir, "java.cjs");
    writeFileSync(file, `#!${process.execPath}\nconst fs = require("node:fs"); const argv = process.argv.slice(2);\n${body}\n`);
    chmodSync(file, 0o755);
    return file;
  };
  const failure = (run: () => unknown): string => {
    try { run(); } catch (error) { return (error as Error).message; }
    throw new Error("失敗しなかった");
  };
  // 標準出力と標準エラーのそれぞれに 2 MiB を書く。
  const noisy = `for (const fd of [1, 2]) for (let i = 0; i < 32; i++) fs.writeSync(fd, "x".repeat(65535) + "\\n");`;
  const world = (): string => {
    const path = join(dir, "java");
    mkdirSync(path);
    writeFileSync(join(path, "level.dat"), gzipSync(writeNbt({ name: "", tag: nbt.compound({ Data: nbt.compound({ DataPacks: nbt.compound({ Enabled: nbt.list("string", []), Disabled: nbt.list("string", []) }) }) }) }, "java")));
    return path;
  };

  it("convertWorld は 1 MiB を超える標準出力・標準エラーでも成功し、既定のヒープ上限を渡す", () => {
    const level = join(dir, "bedrock-level.dat");
    writeFileSync(level, writeBedrockLevelDat({ storageVersion: 10, root: { name: "", tag: nbt.compound({}) } }));
    const args = join(dir, "args.json");
    const java = fakeJava(`${noisy}
fs.writeFileSync(${JSON.stringify(args)}, JSON.stringify(argv));
const out = argv[argv.indexOf("-o") + 1];
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(${JSON.stringify(level)}, out + "/level.dat");`);
    const out = join(dir, "bedrock");
    convertWorld(world(), out, { java, chunkerJar: join(dir, "none.jar") });
    expect(existsSync(join(out, "level.dat"))).toBe(true);
    expect((JSON.parse(readFileSync(args, "utf8")) as string[]).slice(0, 2)).toEqual(["-Xmx2G", "-jar"]);
  });

  it("convertWorld の失敗には終了コードと出力の末尾だけを含め、一時ログを残さない", () => {
    const java = fakeJava(`fs.writeSync(1, "first line\\n"); ${noisy}
fs.writeSync(1, "last stdout\\n"); fs.writeSync(2, "last stderr\\n"); process.exitCode = 3;`);
    const message = failure(() => convertWorld(world(), join(dir, "bedrock"), { java, chunkerJar: join(dir, "none.jar") }));
    expect(message).toContain("終了コード 3");
    expect(message).toContain("last stdout\nlast stderr");
    expect(message).not.toContain("first line");
    expect(message.length).toBeLessThan(10_000);
    expect(readdirSync(dir).filter(name => name.startsWith("je2be-chunker-log-"))).toEqual([]);
  });

  it("タイムアウトとシグナルを区別して伝える", () => {
    const hang = fakeJava(`fs.writeSync(1, "working\\n"); setInterval(() => {}, 1000);`);
    expect(failure(() => runChunker(hang, [], 2000))).toMatch(/2 秒でタイムアウト、シグナル SIGTERM[^]*working/);
    const killed = fakeJava(`process.kill(process.pid, "SIGKILL"); setInterval(() => {}, 1000);`);
    expect(failure(() => runChunker(killed, []))).toMatch(/シグナル SIGKILL[^]*出力はありません/);
  });

  it("メモリ不足ならヒープ上限の増やし方を示す", () => {
    const java = fakeJava(`fs.writeSync(2, "java.lang.OutOfMemoryError: Java heap space\\n"); process.exitCode = 1;`);
    expect(failure(() => runChunker(java, []))).toContain("JAVA_TOOL_OPTIONS=-Xmx4G");
  });

  it("java を起動できないことを伝える", () => {
    expect(failure(() => runChunker(join(dir, "missing"), []))).toMatch(/起動できない.*ENOENT/);
  });
});
