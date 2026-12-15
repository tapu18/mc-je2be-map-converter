import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installCarpet } from "./setup-assets.ts";

const pinnedJar = (content: string) => ({
  url: `https://example.invalid/${content}.jar`,
  sha256: createHash("sha256").update(content).digest("hex"),
});

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "je2be-carpet-")); });
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

it("updates Fabric Loader and Carpet through the verified cache within the same Minecraft version", async () => {
  const fetcher = vi.fn(async (url: string) => new Response(new URL(url).pathname.slice(1, -4)));
  vi.stubGlobal("fetch", fetcher);
  const destination = join(root, "servers");
  const cache = join(root, "cache");
  const first = { minecraftVersion: "26.3", launcher: pinnedJar("launcher-v1"), mod: pinnedJar("mod-v1") };
  const second = { ...first, launcher: pinnedJar("launcher-v2"), mod: pinnedJar("mod-v2") };
  const directory = await installCarpet(first, destination, cache);
  const server = join(directory, "server.jar");
  const mod = join(directory, "mods", "fabric-carpet.jar");
  expect(directory).toBe(join(destination, "java-carpet-26.3"));
  expect(readFileSync(server, "utf8")).toBe("launcher-v1");
  expect(readFileSync(mod, "utf8")).toBe("mod-v1");

  expect(await installCarpet(second, destination, cache)).toBe(directory);
  expect(readFileSync(server, "utf8")).toBe("launcher-v2");
  expect(readFileSync(mod, "utf8")).toBe("mod-v2");
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    first.launcher.url, first.mod.url, second.launcher.url, second.mod.url,
  ]);

  fetcher.mockClear();
  const cachedMod = join(cache, `fabric-carpet-${first.mod.sha256}.jar`);
  writeFileSync(cachedMod, "corrupt");
  await expect(installCarpet(first, destination, cache)).rejects.toThrow(/sha256 mismatch/);
  expect(readFileSync(server, "utf8")).toBe("launcher-v2");
  expect(readFileSync(mod, "utf8")).toBe("mod-v2");

  writeFileSync(cachedMod, "mod-v1");
  await installCarpet(first, destination, cache);
  expect(readFileSync(server, "utf8")).toBe("launcher-v1");
  expect(readFileSync(mod, "utf8")).toBe("mod-v1");
  expect(fetcher).not.toHaveBeenCalled();
});
