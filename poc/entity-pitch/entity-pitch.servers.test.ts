import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer } from "@je2be/bridge";
import { jsonLines } from "../../packages/bridge/src/poc-kit.ts";

const here = dirname(fileURLToPath(import.meta.url));
type Row = {kind: string; delay: number; pitch: number; yaw: number; logicalPitch: number; moves: number[][]};
it("samples native and host pitch and its local-coordinate consumers at exact script ticks", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-pitch-"));
  try {
    cpSync(join(here, "pack"), pack, {recursive: true});
    await build({entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/server"]});
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 31, 31]});
    try {
      // `fill` places nothing until every chunk of its range is loaded (#1464).
      await expect.poll(async () => (await bds.exec("fill 0 89 0 31 89 31 stone")).result?.successCount, {timeout: 20_000}).toBe(1);
      bds.console("scriptevent probe:pitch start");
      await bds.waitForLog(line => line.includes("PITCH_DONE") || line.includes("PITCH_ERROR"), 30_000, "pitch sampling");
      const rows = jsonLines<Row>(bds.log, "PITCH_ROW");
      if (process.env.JE2BE_PITCH_RESULTS) writeFileSync(process.env.JE2BE_PITCH_RESULTS, JSON.stringify({rows, overwrite: jsonLines(bds.log, "PITCH_OVERWRITE")}, null, 2) + "\n");
      expect(bds.log.filter(line => line.includes("PITCH_ERROR"))).toEqual([]);
      expect(rows).toHaveLength(52);
      expect(jsonLines(bds.log, "PITCH_OVERWRITE")).toEqual([
        {delay: 0, pitch: 20, yaw: 30, logicalPitch: -60},
        {delay: 1, pitch: -60, yaw: 30, logicalPitch: -60},
      ]);
      for (const kind of ["armor_stand", "pig", "probe:marker", "host_stand"]) {
        const selected = rows.filter(row => row.kind === kind);
        expect(selected.map(row => row.delay)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 40]);
        expect(selected[0]!.pitch, `${kind} initial pitch`).toBeCloseTo(-60);
        for (const row of selected) {
          const radians = row.pitch * Math.PI / 180;
          const yaw = row.yaw * Math.PI / 180;
          const expected = [-4 * Math.sin(yaw) * Math.cos(radians), -4 * Math.sin(radians), 4 * Math.cos(yaw) * Math.cos(radians)];
          for (const move of row.moves.slice(0, 2)) move.forEach((v, i) => expect(v).toBeCloseTo(expected[i]!, 3));
          row.moves[2]!.forEach((v, i) => expect(v).toBeCloseTo([-1, Math.sqrt(12), Math.sqrt(3)][i]!, 3));
          // The BDS pig keeps its AI, which may turn its head at any tick (#715); only its local-coordinate consumers are checked.
          if (kind === "armor_stand" || kind === "probe:marker") expect(row.pitch, `${kind} pitch at delay ${row.delay}`).toBeCloseTo(Math.min(0, -60 + 10 * row.delay));
          if (kind === "host_stand") expect(row.logicalPitch).toBeCloseTo(-60);
        }
        if (kind === "armor_stand") expect(selected.at(-1)!.pitch).toBeCloseTo(0);

      }
    } finally { await bds.stop(); }
  } finally { rmSync(pack, {recursive: true, force: true}); }
});

it("checks Java pitch after exactly 1 and 40 ticks for armor stands, markers and pigs without AI", async () => {
  const java = await JavaServer.start();
  const observations: {kind: string; delay: number; rotation: string}[] = [];
  let delay = 0;
  try {
    await java.exec("tick freeze");
    for (const kind of ["armor_stand", "marker", "pig"]) {
      const selector = `@e[tag=pitch_${kind},limit=1]`;
      expect(await java.exec(`summon ${kind} 8 100 8 {Tags:["pitch_${kind}"],NoGravity:1b,NoAI:1b}`)).toContain("Summoned");
      await java.exec(`tp ${selector} ~ ~ ~ 30 -60`);
    }
    for (const ticks of [0, 1, 39]) {
      if (ticks) {
        const gameTime = async () => {
          const response = await java.exec("time query gametime");
          const match = response.match(/^The game time is (\d+) tick\(s\)$/);
          if (!match) throw Error(`Unexpected time query: ${response}`);
          return Number(match[1]);
        };
        const target = await gameTime() + ticks;
        await java.exec(`tick step ${ticks}`);
        for (let i = 0; i < 100 && await gameTime() < target; i++) {
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        expect(await gameTime()).toBe(target);
      }
      delay += ticks;
      for (const kind of ["armor_stand", "marker", "pig"]) {
        const rotation = await java.exec(`data get entity @e[tag=pitch_${kind},limit=1] Rotation`);
        observations.push({kind, delay, rotation});
        expect(rotation).toContain("[30.0f, -60.0f]");
      }
    }
    if (process.env.JE2BE_PITCH_RESULTS) writeFileSync(process.env.JE2BE_PITCH_RESULTS + ".java.json", JSON.stringify(observations, null, 2) + "\n");
  } finally { await java.stop(); }
});
