// #806: 実クライアントの通しプレイ（#421）用に、代表マップ全 9 区画の .mcworld を 1 コマンドで出す。
// 照合（full.servers.test.ts）と同じ初期ワールドを変換し、BDS が読み込んだ状態で敵対モブの湧き止めと時刻の固定が効いているかを見る。
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { readBedrockLevelDat } from "@je2be/core";
import { INIT_LOG_MARK } from "@je2be/converter";
import { BedrockServer } from "../bedrock.ts";
import { waitBedrockTicks } from "../poc-kit.ts";
import { representativeMap } from "./reward-room.ts";
import { exportRepresentativeMap } from "./run.ts";

test("exports the full representative map as an importable .mcworld with mob spawning and the clock stopped", async () => {
  const temporary = mkdtempSync(join(tmpdir(), "je2be-representative-export-"));
  try {
    const archive = join(temporary, "representative.mcworld");
    const report = await exportRepresentativeMap(representativeMap, archive);
    expect(report.unclassified).toEqual([]);
    for (const path of [archive, `${archive}.report.json`, `${archive}.report.md`, join(`${archive}.java-world`, "level.dat")]) {
      expect(existsSync(path), path).toBe(true);
    }
    await expect(exportRepresentativeMap(representativeMap, archive)).rejects.toThrow("出力が既にあります");

    const world = join(temporary, "loaded");
    mkdirSync(world);
    execFileSync("unzip", ["-q", archive, "-d", world]);
    const level = readBedrockLevelDat(new Uint8Array(readFileSync(join(world, "level.dat")))).root.tag.value;
    const rules = { domobspawning: level.get("domobspawning")?.value, dodaylightcycle: level.get("dodaylightcycle")?.value, LevelName: level.get("LevelName")?.value };
    console.log(`export: level.dat ${JSON.stringify({ ...rules, Time: String(level.get("Time")?.value) })}`);
    expect(rules).toEqual({ domobspawning: 0, dodaylightcycle: 0, LevelName: "je2be representative map" });

    // What the server actually applies after loading the converted world, not only what the file says.
    const bds = await BedrockServer.start({ world, worldSettings: "preserve" });
    try {
      await bds.waitForLog((line) => line.includes(INIT_LOG_MARK), 30_000, "init pack");
      // Read only lines printed after the command: waitForLog also matches earlier lines.
      const query = async (command: string, pattern: RegExp) => {
        const start = bds.log.length;
        bds.console(command);
        await expect.poll(() => bds.log.slice(start).find((line) => pattern.test(line)), { timeout: 5000 }).toBeDefined();
        return bds.log.slice(start).find((line) => pattern.test(line))!;
      };
      for (const rule of ["domobspawning", "dodaylightcycle"]) {
        expect(await query(`gamerule ${rule}`, new RegExp(`\\] ${rule} = `, "i"))).toMatch(new RegExp(`${rule} = false$`, "i"));
      }
      const before = await query("time query daytime", /day ?time/i);
      await waitBedrockTicks(bds, 100);
      const after = await query("time query daytime", /day ?time/i);
      const daytime = (line: string) => Number(/(\d+)\s*$/.exec(line)?.[1]);
      console.log(`export: daytime ${daytime(before)} -> ${daytime(after)}`);
      expect(daytime(after)).toBe(daytime(before));
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}, 600_000);
