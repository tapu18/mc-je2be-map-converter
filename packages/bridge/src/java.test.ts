import { afterEach, expect, it, vi } from "vitest";
import { waitForJavaChunk } from "./java.ts";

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
