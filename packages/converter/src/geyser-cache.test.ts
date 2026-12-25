import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { gzipSync } from "node:zlib";
import { nbt, writeNbt } from "@je2be/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const sources = {
  "blocks.nbt": gzipSync(writeNbt({ name: "", tag: nbt.compound({
    bedrock_mappings: nbt.list("compound", [nbt.compound({ bedrock_identifier: nbt.string("brick_block") })]),
  }) }, "java")),
  "items.json": "{}",
  "sounds.json": "{}",
  "particles.json": "{}",
  LICENSE: "Fixture license\n",
  "java-blocks.json": JSON.stringify({ "minecraft:bricks": { states: [{ id: 0 }] } }),
};

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "je2be-geyser-cache-"));
  vi.doMock("./geyser-source.ts", async (original) => {
    const { GEYSER_SOURCE } = await original<typeof import("./geyser-source.ts")>();
    const sha256 = Object.fromEntries(Object.entries(sources).map(([name, data]) =>
      [name, createHash("sha256").update(data).digest("hex")]));
    return { GEYSER_SOURCE: { ...GEYSER_SOURCE, sha256 } };
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.doUnmock("./geyser-source.ts");
  vi.resetModules();
  rmSync(directory, { recursive: true, force: true });
});

it("generates the current mapping tables alongside legacy Geyser files and detects corruption in that revision", async () => {
  const { GEYSER_SOURCE } = await import("./geyser-source.ts");
  const { fetchGeyserSources, generateGeyserMappings } = await import("./geyser.ts");
  const cache = join(directory, "geyser-source");
  const previous = join(cache, "previous-revision");
  mkdirSync(previous, { recursive: true });
  for (const location of [cache, previous]) writeFileSync(join(location, "blocks.nbt"), "previous blocks");

  const fetcher = vi.fn(async (url: string) => {
    const name = basename(new URL(url).pathname) as keyof typeof sources;
    return new Response(new Uint8Array(Buffer.from(sources[name])));
  });
  vi.stubGlobal("fetch", fetcher);
  const source = await fetchGeyserSources(cache);
  expect(source).toBe(join(cache, GEYSER_SOURCE.revision));
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(
    ["blocks.nbt", "items.json", "sounds.json", "particles.json", "LICENSE"].map(
      name => `https://raw.githubusercontent.com/GeyserMC/mappings/${GEYSER_SOURCE.revision}/${name}`,
    ),
  );

  const report = join(directory, "blocks.json");
  const output = join(directory, "mappings");
  writeFileSync(report, sources["java-blocks.json"]);
  generateGeyserMappings(source, report, output);
  expect(JSON.parse(readFileSync(join(output, "mappings.json"), "utf8"))).toMatchObject({
    source: { revision: GEYSER_SOURCE.revision },
    blocks: [{ java: { id: "minecraft:bricks" }, bedrock: { id: "minecraft:brick_block" } }],
  });
  for (const location of [cache, previous]) {
    expect(readFileSync(join(location, "blocks.nbt"), "utf8")).toBe("previous blocks");
  }

  fetcher.mockClear();
  await expect(fetchGeyserSources(cache)).resolves.toBe(source);
  writeFileSync(join(source, "blocks.nbt"), "corrupt");
  await expect(fetchGeyserSources(cache)).rejects.toThrow(/blocks\.nbt: SHA-256 mismatch/);
  expect(fetcher).not.toHaveBeenCalled();
});

/** 最初の要求（blocks.nbt）だけ responses を順に返し、尽きたら正しい原データを返す。待ち時間は偽の時計で進める。 */
async function fetchWith(responses: (() => Response)[]) {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const fetcher = vi.fn(async (url: string) => {
    const next = responses.shift();
    if (next) return next();
    return new Response(new Uint8Array(Buffer.from(sources[basename(new URL(url).pathname) as keyof typeof sources])));
  });
  vi.stubGlobal("fetch", fetcher);
  const { fetchGeyserSources } = await import("./geyser.ts");
  const started = Date.now();
  const result = fetchGeyserSources(directory).then(source => ({ source }), (error: Error) => ({ error }));
  await vi.runAllTimersAsync();
  return { result: await result, fetcher, warn, elapsed: Date.now() - started };
}
const status = (code: number, headers: Record<string, string> = {}) => () => new Response("", { status: code, headers });

it("retries HTTP 429, 5xx and connection errors, then saves the verified file (#1462)", async () => {
  const { result, fetcher, warn, elapsed } = await fetchWith([
    status(503), status(429, { "retry-after": "20" }), () => { throw new TypeError("fetch failed"); },
  ]);
  if (!("source" in result)) throw result.error;
  expect(readFileSync(join(result.source, "blocks.nbt"))).toEqual(sources["blocks.nbt"]);
  expect(fetcher).toHaveBeenCalledTimes(3 + 5);
  expect(warn).toHaveBeenCalledTimes(3);
  expect(elapsed).toBe(2_000 + 20_000 + 8_000);
});

it("caps a long Retry-After", async () => {
  const { result, elapsed } = await fetchWith([status(429, { "retry-after": "3600" })]);
  expect(result).toHaveProperty("source");
  expect(elapsed).toBe(60_000);
});

it("gives up after five attempts when the failure persists", async () => {
  const { result, fetcher } = await fetchWith(Array.from({ length: 10 }, () => status(503)));
  expect(result).toMatchObject({ error: { message: expect.stringMatching(/blocks\.nbt: HTTP 503$/) } });
  expect(fetcher).toHaveBeenCalledTimes(5);
});

it.each([
  ["HTTP 404", status(404), /blocks\.nbt: HTTP 404$/],
  ["a hash mismatch", () => new Response("tampered"), /blocks\.nbt: SHA-256 mismatch/],
])("does not retry %s", async (_name, response, message) => {
  const { result, fetcher } = await fetchWith([response]);
  expect(result).toMatchObject({ error: { message: expect.stringMatching(message) } });
  expect(fetcher).toHaveBeenCalledTimes(1);
});
