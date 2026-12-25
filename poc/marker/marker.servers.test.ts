import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { CommandParser, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { jsonLines } from "../../packages/bridge/src/poc-kit.ts";
import type { ReloadResult, SetupResult } from "./probe.ts";

const here = dirname(fileURLToPath(import.meta.url));

async function call<Result>(bds: BedrockServer, op: string): Promise<Result> {
  const from = bds.log.length;
  bds.console(`scriptevent probe:marker ${op}`);
  await bds.waitForLog(line => line.includes(`MARKER_PROBE {"op":"${op}"`), 60_000, op);
  const reply = jsonLines<{result?: Result; error?: string}>(bds.log, "MARKER_PROBE", from)[0];
  if (!reply || reply.result === undefined) throw Error(reply?.error ?? "missing marker probe response");
  return reply.result;
}

it("compares native and runtime marker candidates and reloads their typed data", async () => {
  const tree = JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode;
  const parser = new CommandParser(tree, {textFormat: "snbt"});
  const source = "execute as @e[type=marker,tag=marker_probe,sort=nearest,limit=1] at @s run say marker";
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(JSON.stringify(parsed));
  const pack = mkdtempSync(join(tmpdir(), "je2be-marker-"));
  try {
    cpSync(join(here, "pack"), pack, {recursive: true});
    await build({
      entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"),
      bundle: true, format: "esm", external: ["@minecraft/server"], define: {runtimeChain: JSON.stringify(toCommandIR(source, parsed.nodes))},
    });
    let bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 31, 31]});
    try {
      // `fill` places nothing until every chunk of its range is loaded (#1464).
      await expect.poll(async () => (await bds.exec("fill 1 89 1 25 89 19 gold_block")).result?.successCount, {timeout: 20_000}).toBe(1);
      const setup = await call<SetupResult>(bds, "setup");
      bds = await bds.restart();
      const reload = await call<ReloadResult>(bds, "reload");
      const output = process.env.JE2BE_MARKER_RESULTS;
      if (output) writeFileSync(output, JSON.stringify({setup, reload}, null, 2) + "\n");

      const kinds = ["virtual", "custom", "stand"] as const;
      const snapshot = (kind: typeof kinds[number], count: number) => ({
        count,
        runtimeTypeCount: count,
        scriptPhysicalCount: kind === "virtual" ? 0 : count,
        positionsMatch: true,
        idsMatch: true,
        typedData: true,
        native: {literal: false, tagOnly: kind !== "virtual", rewritten: kind !== "virtual",
          as: kind !== "virtual", at: kind !== "virtual", asAt: kind !== "virtual"},
      });
      expect(setup.physicalMarkerCount).toBe(0);
      expect(setup.candidates.map(row => row.kind)).toEqual(kinds);
      for (const row of setup.candidates) {
        expect(row).toMatchObject({
          count: 300, totalSelected: 60_000, runtimeAsAt: {as: true, at: true, success: true},
          invisibilityEffect: row.kind === "stand", beforeRestart: snapshot(row.kind, 300),
          falls: row.kind === "virtual" ? null : row.kind === "stand",
        });
        expect(row.propertyBytes).toBeGreaterThan(0);
        if (row.kind === "virtual") {
          expect(row.collisionExtent).toBeNull();
        } else {
          if (!row.collisionExtent) throw Error("missing physical collision bounds");
          for (const halfSize of Object.values(row.collisionExtent)) {
            if (row.kind === "custom") expect(halfSize).toBeLessThan(0.01);
            else expect(halfSize).toBeGreaterThan(0.1);
          }
        }
      }
      expect(reload).toEqual({candidates: kinds.map(kind => snapshot(kind, 1)), ordinaryStandCount: 1, allStandCount: 2});
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(pack, {recursive: true, force: true});
  }
});

it("checks Java marker data and dimensions with the Java selector", async () => {
  const java = await JavaServer.start();
  try {
    const marker = "@e[type=minecraft:marker,tag=marker_poc,limit=1]";
    expect(await java.exec('summon marker 2.5 90 2.5 {Tags:["marker_poc"],width:3.5f,height:7s,data:{width:3.5f,height:7s}}')).toContain("Summoned");
    expect(await java.exec(`data get entity ${marker} data.width`)).toContain("3.5f");
    expect(await java.exec(`data get entity ${marker} data.height`)).toContain("7s");
    for (const path of ["width", "height"]) {
      expect(await java.exec(`data get entity ${marker} ${path}`)).toContain("no elements matching");
    }
    expect(await java.exec(`execute positioned 0 120 0 as ${marker} at @s if entity @s[type=marker,distance=..0.1]`)).toContain("Test passed");
  } finally {
    await java.stop();
  }
});
