import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { convertWorld } from "@je2be/converter";
import { BedrockServer } from "./bedrock.ts";
import type { Vec3 } from "./java-dump.ts";
import { JavaServer } from "./java.ts";
import { paths } from "./paths.ts";
import { waitBedrockTicks } from "./poc-kit.ts";
import { rewriteResources } from "./rewrite-resources.ts";

const config = JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8")) as { chunker: { version: string } };
const chunkerJar = join(paths.servers, "tools", `chunker-cli-${config.chunker.version}.jar`);
const cases = ["floor", "ceiling"].flatMap(face => ["east", "south", "west", "north"].flatMap(facing => [true, false].map(powered => ({
  face, facing, powered,
  direction: `${face === "floor" ? "up" : "down"}_${facing === "east" || facing === "west" ? "east_west" : "north_south"}`,
  block: `minecraft:lever[face=${face},facing=${facing},powered=${powered}]`,
}))));

function positions(face: string, i: number, z: number): { lamp: Vec3; lever: Vec3 } {
  const x = 2 + i * 4;
  return { lamp: [x, -50, z], lever: [x, face === "floor" ? -49 : -51, z] };
}

const commandPlacement = cases.map(({ face, block }, i) => `setblock ${positions(face, i, 24).lever.join(" ")} ${block}`);

it("preserves Java lever power in rewritten setblock and converted Chunker terrain", async () => {
  const work = mkdtempSync(join(tmpdir(), "je2be-lever-placement-"));
  try {
    const converted = join(work, "converted");
    const customBlock: Vec3 = [2, -50, 12];
    const java = await JavaServer.start({ forceload: [0, 0, 63, 31] });
    try {
      for (const [i, { face, block }] of cases.entries()) {
        const { lamp, lever } = positions(face, i, 8);
        expect(await java.exec(`setblock ${lamp.join(" ")} minecraft:redstone_lamp`)).toContain("Changed the block");
        expect(await java.exec(`setblock ${lever.join(" ")} ${block}`)).toContain("Changed the block");
        expect(await java.exec(`setblock ${lever[0]} -50 16 minecraft:command_block{Command:${JSON.stringify(commandPlacement[i])}}`)).toContain("Changed the block");
      }
      for (const [i, { face, block, powered }] of cases.entries()) {
        const { lamp, lever } = positions(face, i, 8);
        expect(await java.exec(`execute if block ${lever.join(" ")} ${block}`)).toContain("Test passed");
        expect(await java.exec(`execute if block ${lamp.join(" ")} minecraft:redstone_lamp[lit=${powered}]`), block).toContain("Test passed");
      }
      expect(await java.exec(`setblock ${customBlock.join(" ")} minecraft:gold_block`)).toContain("Changed the block");
    } finally {
      await java.stop();
    }
    const integratedMappings = join(java.worldDirectory, "block_mappings.chunker.json");
    const mappingJson = JSON.stringify({ identifiers: [{ old_identifier: "minecraft:gold_block", new_identifier: "minecraft:diamond_block" }] });
    writeFileSync(integratedMappings, mappingJson);
    const resources = await rewriteResources();
    const report = convertWorld(java.worldDirectory, converted, { java: paths.java, chunkerJar, rewrite: resources });
    expect(readFileSync(integratedMappings, "utf8")).toBe(mappingJson);
    const rewritten = new Map(report.commands?.commandBlocks.map(entry => [entry.java, entry]));
    const bds = await BedrockServer.start({ world: converted });
    try {
      const set = async (command: string) => {
        expect(await bds.exec(command), command).toMatchObject({ ok: true, result: { successCount: 1 } });
      };
      const read = async (position: Vec3) => {
        const result = await bds.request<{ type: string; states: Record<string, unknown> }[]>("blocks", { from: position });
        expect(result.ok).toBe(true);
        expect(result.result).toHaveLength(1);
        return result.result![0]!;
      };
      const readLamp = async (position: Vec3) => {
        const { type } = await read(position);
        expect(["minecraft:redstone_lamp", "minecraft:lit_redstone_lamp"]).toContain(type);
        return type === "minecraft:lit_redstone_lamp";
      };
      const savedLamps: boolean[] = [];
      expect((await read(customBlock)).type).toBe("minecraft:diamond_block");
      for (const [i, { face }] of cases.entries()) {
        const terrain = positions(face, i, 8);
        savedLamps.push(await readLamp(terrain.lamp));
        // Replace the imported lamp with a fresh one to measure the lever's output.
        // Keep a supporting block in place while replacing a lamp that carries a lever.
        await set(`setblock ${terrain.lamp.join(" ")} stone`);
        await set(`setblock ${terrain.lamp.join(" ")} redstone_lamp`);
        const placed = positions(face, i, 24);
        await set(`setblock ${placed.lamp.join(" ")} redstone_lamp`);
        const command = rewritten.get(commandPlacement[i]!);
        expect(command, commandPlacement[i]).toMatchObject({ status: "rewritten", bedrock: expect.any(String) });
        await set(command!.bedrock!);
      }
      await waitBedrockTicks(bds, 4);
      for (const [i, { face, block, powered, direction }] of cases.entries()) {
        expect(savedLamps[i], `imported lamp: ${block}`).toBe(powered);
        for (const z of [8, 24]) {
          const { lamp, lever } = positions(face, i, z);
          const label = `${z === 8 ? "terrain" : "setblock"}: ${block}`;
          expect(await read(lever), label).toMatchObject({ type: "minecraft:lever", states: { lever_direction: direction, open_bit: powered } });
          expect(await readLamp(lamp), label).toBe(powered);
        }
      }
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 240_000);
