import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer, jsonLines } from "@je2be/bridge";
import { entityStructure, structures } from "./structures.ts";

// #964. JE2BE_SUMMON_RECORD=1 rewrites results.bedrock.json.
const here = dirname(fileURLToPath(import.meta.url)), file = join(here, "results.bedrock.json");
type Row = { name: string; error?: string; path?: Record<string, unknown> };

it("spawns by script the types that summon rejects", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-summon-"));
  try {
    cpSync(join(here, "pack"), pack, { recursive: true });
    await build({ entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/server"] });
    mkdirSync(join(pack, "structures/probe"), { recursive: true });
    for (const structure of structures) writeFileSync(join(pack, `structures/probe/${structure.name}.mcstructure`), entityStructure(structure));
    const bds = await BedrockServer.start({ behaviorPacks: [pack], betaApis: true, tickingArea: [0, 0, 63, 63] });
    try {
      // `fill` places nothing until every chunk of its range is loaded (#1464).
      await expect.poll(async () => (await bds.exec("fill 0 -60 0 60 -60 60 stone")).result?.successCount, {timeout: 20_000}).toBe(1);
      bds.console("scriptevent probe:summon");
      await bds.waitForLog(line => line.includes("SUMMON_DONE"), 90_000, "probe");
    } finally { await bds.stop(); }
    const rows = jsonLines<Row>(bds.log, "SUMMON_ROW");
    if (process.env.JE2BE_SUMMON_RECORD) writeFileSync(file, "[\n" + rows.map(row => JSON.stringify(row)).join(",\n") + "\n]\n");
    const outcome = (list: Row[]) => Object.fromEntries(list.map(row => [row.name, row.error ?? "spawned"]));
    expect(outcome(rows)).toEqual(outcome(JSON.parse(readFileSync(file, "utf8")) as Row[]));
  } finally { rmSync(pack, { recursive: true, force: true }); }
}, 180_000);
