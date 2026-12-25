import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer } from "@je2be/bridge";
import { jsonLines } from "../../packages/bridge/src/poc-kit.ts";

const here = fileURLToPath(new URL(".", import.meta.url));

it("observes Bedrock bookshelf interactions and identity of signed books", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-bookshelf-"));
  try {
    writeFileSync(join(pack, "manifest.json"), JSON.stringify({
      format_version: 2,
      header: {
        name: "Bookshelf probe", description: "Issue #1037",
        uuid: "7577b560-8db2-47b8-ad7d-92b77df2a48f", version: [0, 1, 0], min_engine_version: [1, 26, 70],
      },
      modules: [{
        type: "script", language: "javascript", uuid: "d3cb5f15-905e-4886-bc35-496037f86abe",
        version: [0, 1, 0], entry: "scripts/main.js",
      }],
      dependencies: [
        {module_name: "@minecraft/server", version: "2.11.0"},
        {module_name: "@minecraft/server-gametest", version: "1.0.0-beta"},
      ],
    }));
    await build({entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/*"]});
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 31, 31]});
    try {
      // `fill` places nothing until every chunk of its range is loaded (#1464).
      await expect.poll(async () => (await bds.exec("fill 6 -60 6 16 -60 12 stone")).result?.successCount, {timeout: 20_000}).toBe(1);
      bds.console("scriptevent probe:bookshelf run");
      await bds.waitForLog(line => line.includes("BOOKSHELF_DONE"), 45_000, "bookshelf probe");
      const errors = jsonLines(bds.log, "BOOKSHELF_ERROR");
      expect(errors).toEqual([]);
      const results = jsonLines(bds.log, "BOOKSHELF");
      const output = process.env.JE2BE_BOOKSHELF_RESULTS;
      if (output) writeFileSync(output, JSON.stringify(results, null, 2) + "\n");
      expect(results).toEqual(JSON.parse(readFileSync(join(here, "results.bedrock.json"), "utf8")));
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(pack, {recursive: true, force: true});
  }
});
