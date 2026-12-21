// #961: which Bedrock state the stable Script API can change for Java's attributes (probe.ts).
// JE2BE_ATTRIBUTE_RESULTS=1 rewrites results.bedrock.json.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer } from "@je2be/bridge";
import { jsonLines } from "../../packages/bridge/src/poc-kit.ts";

const here = dirname(fileURLToPath(import.meta.url));
it("measures the Bedrock state behind attributes", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-attribute-"));
  try {
    cpSync(join(here, "../entity-data-fields/pack"), pack, {recursive: true});
    await build({entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/server", "@minecraft/server-gametest"]});
    const bds = await BedrockServer.start({behaviorPacks: [pack], betaApis: true, tickingArea: [0, 0, 31, 31]});
    let rows: Record<string, any>[];
    try {
      bds.console("scriptevent probe:attribute x");
      await bds.waitForLog(line => /ATTR_(DONE|ERROR)/.test(line), 120_000, "attribute probe");
      rows = jsonLines<Record<string, any>>(bds.log, "ATTR_ROW");
      expect(bds.log.filter(line => line.includes("ATTR_ERROR"))).toEqual([]);
    } finally { await bds.stop(); }
    if (process.env.JE2BE_ATTRIBUTE_RESULTS) writeFileSync(join(here, "results.bedrock.json"), "[\n" + rows.map(row => JSON.stringify(row)).join(",\n") + "\n]\n");
  } finally { rmSync(pack, {recursive: true, force: true}); }
}, 200_000);
