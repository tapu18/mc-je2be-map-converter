// #377: Java の execute if/unless の条件の種類が BE のコマンドにあるか、biome をランタイムで読む手段（Dimension.getBiome）があるかを BDS で試す。
// 結果は poc/execute-conditions/results.json に書き出す（台帳の上書きの根拠としてコミットする）。
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { BedrockServer } from "@je2be/bridge";

const here = dirname(fileURLToPath(import.meta.url));

// 先頭の数個は BE にある条件の対照。残りは Java だけにある条件。
const probes = [
  "execute if score \"#a\" probe matches 3", // BE は # で始まる名前を引用符なしで読めない（findings.md）
  "execute if score \"#a\" probe < \"#b\" probe",
  "execute if block 8 -60 8 air",
  "execute if blocks 8 -60 8 8 -60 8 9 -60 9 all",
  "execute if entity @e",
  "execute if biome 8 -60 8 plains",
  "execute unless biome 8 -60 8 minecraft:plains",
  "execute if loaded 8 -60 8",
  "execute if dimension overworld",
  "execute if function je2be:probe",
  "execute if data storage je2be:probe value",
  "execute if data entity @e[c=1] Pos",
  "execute if data block 8 -60 8 Items",
  "execute if predicate je2be:probe",
  "execute if items entity @e[c=1] weapon.mainhand stone",
  "execute if items block 8 -60 8 container.0 stone",
  "execute if slots entity @e[c=1] weapon.mainhand",
  "execute if stopwatch je2be:probe 0..",
];

it("probes Java execute conditions on BDS and reads biomes through the Script API", async () => {
  const bds = await BedrockServer.start();
  try {
    const run = async (command: string) => {
      const result = await bds.exec(command);
      return result.ok ? { ok: true, successCount: result.result!.successCount } : { ok: false, error: result.error };
    };
    for (const command of ["scoreboard objectives add probe dummy", "scoreboard players set #a probe 3", "scoreboard players set #b probe 5", "summon armor_stand 8 -60 8"]) {
      expect(await run(command), command).toMatchObject({ ok: true });
    }
    const commands: Record<string, unknown> = {};
    for (const command of probes) commands[command] = await run(command);
    const biomes: Record<string, unknown> = {};
    for (const pos of [[8, -60, 8], [8, -61, 8], [40, 0, 40]]) {
      const result = await bds.request<string>("biome", { pos });
      biomes[pos.join(" ")] = result.ok ? result.result : { error: result.error };
    }
    writeFileSync(join(here, "results.json"), JSON.stringify({ commands, biomes }, null, 2) + "\n");
    // BE にある条件は成り立つ（対照）。
    for (const command of probes.slice(0, 5)) expect(commands[command], command).toMatchObject({ ok: true, successCount: 1 });
    expect(typeof biomes["8 -60 8"]).toBe("string");
  } finally {
    await bds.stop();
  }
}, 180_000);
