import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { acquireServerTestLock } from "./server-test-lock.ts";

function lockPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "je2be-server-lock-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "nested", "server-tests.lock");
}

it("makes the next run wait, names the owner and hands the lock over on release", async () => {
  const path = lockPath();
  const release = await acquireServerTestLock(path);
  const messages: string[] = [];
  let acquired = false;
  const next = acquireServerTestLock(path, { pollMs: 5, log: (m) => messages.push(m) }).then((r) => { acquired = true; return r; });
  await expect.poll(() => messages).toEqual([expect.stringContaining(`pid ${process.pid}`)]);
  expect(acquired).toBe(false);
  release();
  (await next)();
});

it("recovers when another process holding the lock is killed", async () => {
  const path = lockPath();
  const module = fileURLToPath(new URL("./server-test-lock.ts", import.meta.url));
  const child = spawn(process.execPath, ["--input-type=module", "-e",
    `const { acquireServerTestLock } = await import(${JSON.stringify(module)}); await acquireServerTestLock(${JSON.stringify(path)}); console.log("held"); setInterval(() => {}, 1000);`],
  { stdio: ["ignore", "pipe", "inherit"] });
  onTestFinished(() => { child.kill("SIGKILL"); });
  await once(child.stdout, "data");
  const messages: string[] = [];
  const next = acquireServerTestLock(path, { pollMs: 5, log: (m) => messages.push(m) });
  await expect.poll(() => messages).toEqual([expect.stringContaining(`pid ${child.pid}`)]);
  child.kill("SIGKILL");
  (await next)();
});

it("is enforced by the server test configuration", () => {
  // The config lies outside this package's TypeScript project, so read it instead of importing it.
  const config = readFileSync(new URL("../../../vitest.servers.config.ts", import.meta.url), "utf8");
  expect(config).toContain('globalSetup: ["packages/bridge/src/server-test-lock.ts"]');
});
