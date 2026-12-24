import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { convertWorld, DEFAULT_CHUNKER_FORMAT } from "@je2be/converter";
import { BedrockServer } from "./bedrock.ts";
import { JavaServer } from "./java.ts";
import { paths } from "./paths.ts";

const config = JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8")) as { chunker: { version: string } };
const x = 4096;
const z = -4096;
const pos = [x, -60, z];

async function expectRunning(bds: BedrockServer) {
  const reset = await bds.exec("scoreboard players set counter far 0");
  expect(reset.result?.successCount).toBe(1);
  await expect.poll(async () => {
    const {result} = await bds.request<{objective: string; scores: {participant: string; score: number}[]}[]>("scores");
    return result?.find(objective => objective.objective === "far")?.scores.find(score => score.participant === "counter")?.score ?? 0;
  }, { timeout: 10_000 }).toBeGreaterThan(0);
}

it("restores Java's saved forceload after Chunker drops it, including on BDS restart", async () => {
  const java = await JavaServer.start({ enableCommandBlock: true, forceload: [x, z, x, z] });
  const source = java.worldDirectory;
  try {
    await java.exec("scoreboard objectives add far dummy");
    await java.exec("scoreboard players set counter far 0");
    expect(await java.exec(`setblock ${x} -60 ${z} minecraft:repeating_command_block[facing=east]{Command:"scoreboard players add counter far 1",auto:1b}`))
      .toContain("Changed the block");
    await expect.poll(() => java.exec("scoreboard players get counter far"), { timeout: 10_000 })
      .toMatch(/counter has [1-9]\d*/);
  } finally { await java.stop(); }

  const work = mkdtempSync(join(paths.servers, "saved-forceload-"));
  const chunkerJar = join(paths.servers, "tools", `chunker-cli-${config.chunker.version}.jar`);
  try {
    const baseline = join(work, "baseline");
    execFileSync(paths.java, ["-jar", chunkerJar, "-i", source, "-f", DEFAULT_CHUNKER_FORMAT, "-o", baseline], { timeout: 120_000 });
    let bds = await BedrockServer.start({ world: baseline, tickingArea: false });
    try {
      bds.console("tickingarea list all-dimensions");
      await bds.waitForLog(line => /no ticking areas/i.test(line), 10_000, "Chunker output has no ticking areas");
      expect((await bds.request<boolean>("loaded", {pos})).result).toBe(false);
    } finally { await bds.stop(); }

    const converted = join(work, "converted");
    const report = convertWorld(source, converted, {
      java: paths.java, chunkerJar,
      rewrite: { commandsJson: paths.commandsReport, blocksJson: paths.blocksReport, mappingsJson: paths.mappings },
    });
    expect(report.savedForceload).toEqual({areas: 1, scheduled: 1, omitted: [], errors: []});
    bds = await BedrockServer.start({ world: converted, worldSettings: "preserve", tickingArea: false });
    try {
      await expectRunning(bds);
      bds = await bds.restart();
      await expectRunning(bds);
    } finally { await bds.stop(); }
  } finally { rmSync(work, { recursive: true, force: true }); }
});
