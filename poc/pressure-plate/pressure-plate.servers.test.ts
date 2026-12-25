// #1512: 踏まれた感圧板の redstone_signal と、対応表のどの行にもない BE の状態の値。JE2BE_PLATE_RECORD=1 で結果を書き直す。
// Java との照合は scenarios/datapack/pressure-plate。
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer, jsonLines, paths } from "@je2be/bridge";
import type { MappingTables } from "@je2be/core";
import { unmappedStateValues, type BlockStateValues } from "./state-values.ts";

const here = dirname(fileURLToPath(import.meta.url)), file = join(here, "results.json");

it("records the signal of pressed plates and the state values that the block table lacks", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-plates-"));
  try {
    cpSync(join(here, "pack"), pack, {recursive: true});
    await build({entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/*"]});
    const bds = await BedrockServer.start({behaviorPacks: [pack], betaApis: true, tickingArea: [0, 0, 63, 63]});
    try {
      bds.console("scriptevent probe:plates");
      await bds.waitForLog(line => /PLATE_(DONE|FAILED)|ran with error/.test(line), 45_000, "probe");
    } finally { await bds.stop(); }
    const [measured] = jsonLines(bds.log, "PLATE_RESULT");
    expect(measured, bds.log.join("\n")).toBeDefined();
    const states: BlockStateValues = Object.assign({}, ...jsonLines<BlockStateValues>(bds.log, "PLATE_STATES"));
    const tables = JSON.parse(readFileSync(paths.mappings, "utf8")) as MappingTables;
    const result = {...measured, unmapped: unmappedStateValues(tables, states)};
    if (process.env.JE2BE_PLATE_RECORD) writeFileSync(file, JSON.stringify(result, null, 1).replace(/\n\s+(?=[-\d"][^:\n]*(,?)\n)/g, " ") + "\n");
    expect(result).toEqual(JSON.parse(readFileSync(file, "utf8")));
  } finally { rmSync(pack, {recursive: true, force: true}); }
}, 120_000);
