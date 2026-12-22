import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { JavaServer, JavaStartError, waitForJavaChunk, waitForJavaChunks } from "./java.ts";
import { paths } from "./paths.ts";

const dimension = "minecraft:the_nether";
const pos = [10, 80, 10] as [number, number, number];
const command = "execute in minecraft:the_nether if loaded 10 80 10";

afterEach(() => vi.useRealTimers());

it("waits for the target chunk to load", async () => {
  vi.useFakeTimers();
  const exec = vi.fn().mockResolvedValueOnce("Test failed").mockResolvedValue("Test passed");
  const ready = waitForJavaChunk({ exec }, dimension, pos);

  await vi.runAllTimersAsync();
  await ready;
  expect(exec.mock.calls).toEqual([[command], [command]]);
});

it("reports the dimension and coordinates when the chunk does not load", async () => {
  vi.useFakeTimers();
  const exec = vi.fn().mockResolvedValue("Test failed");
  const failure = expect(waitForJavaChunk({ exec }, dimension, pos)).rejects.toThrow(
    `Timed out waiting for Java chunk: ${command}: Test failed`,
  );

  await vi.advanceTimersByTimeAsync(60_000);
  await failure;
});

it("waits for every chunk in the forceload area, not only the corner chunk", async () => {
  const exec = vi.fn().mockResolvedValue("Test passed");
  await waitForJavaChunks({ exec }, "minecraft:overworld", [0, 0, 31, 20]);
  expect(exec.mock.calls.map(([c]) => c)).toEqual([
    "execute in minecraft:overworld if loaded 0 0 0",
    "execute in minecraft:overworld if loaded 16 0 0",
    "execute in minecraft:overworld if loaded 0 0 16",
    "execute in minecraft:overworld if loaded 16 0 16",
  ]);
});

// 実サーバーでの確認は bridge.servers.test.ts。ここでは java の代わりのスクリプトで失敗の種類を分ける
async function failStart(script: string, startTimeoutMs: number): Promise<JavaStartError> {
  const dir = mkdtempSync(join(tmpdir(), "je2be-java-start-"));
  try {
    const java = join(dir, "java");
    writeFileSync(java, `#!/bin/sh\n${script}\n`);
    chmodSync(java, 0o755);
    const error = await JavaServer.start({ runtime: { java, serverDirectory: dir }, startTimeoutMs }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(JavaStartError);
    expect(existsSync(join(dir, ".je2be.lock"))).toBe(false);
    return error as JavaStartError;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it("keeps a separate log for each failed start (#860)", async () => {
  const errors: JavaStartError[] = [];
  try {
    errors.push(await failStart("echo first; exec sleep 60", 1_000));
    errors.push(await failStart("echo second; echo broken >&2; exit 3", 30_000));
    const [timedOut, exited] = errors as [JavaStartError, JavaStartError];
    expect(timedOut.message).toContain("timeout waiting for java server start");
    expect(timedOut.message).toContain(timedOut.logFile);
    expect(exited.reason).toBe("process exited (3) while waiting for java server start");
    // CI の成果物は servers/*.log
    for (const error of errors) expect(dirname(error.logFile)).toBe(paths.servers);
    expect(readFileSync(timedOut.logFile, "utf8")).toBe("# timeout waiting for java server start\nfirst\n");
    expect(readFileSync(exited.logFile, "utf8")).toMatch(/^# process exited \(3\)[^]*second/);
    expect(readFileSync(exited.logFile, "utf8")).toContain("broken");
  } finally {
    for (const error of errors) rmSync(error.logFile, { force: true });
  }
}, 30_000);

it("reports a missing java executable as a failed start", async () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-java-start-"));
  const error = await JavaServer.start({ runtime: { java: join(dir, "missing"), serverDirectory: dir } }).catch((e: unknown) => e);
  rmSync(dir, { recursive: true, force: true });
  expect(error).toBeInstanceOf(JavaStartError);
  rmSync((error as JavaStartError).logFile, { force: true });
}, 30_000);
