// #1357: BE の light_block 系の ID について、give で渡るアイテム、clear・hasitem の一致、置いた明るさを BDS で確かめる。JE2BE_LIGHT_RECORD=1 で結果を書き直す。
// Java との照合は scenarios/convert/give-light。
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer, jsonLines } from "@je2be/bridge";

const here = dirname(fileURLToPath(import.meta.url)), file = join(here, "results.json");

it("records which light_block IDs Bedrock gives, clears and places", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-light-"));
  try {
    cpSync(join(here, "pack"), pack, {recursive: true});
    await build({entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/*"]});
    const bds = await BedrockServer.start({behaviorPacks: [pack]});
    try {
      bds.console("scriptevent probe:light");
      await bds.waitForLog(line => /LIGHT_(DONE|FAILED)/.test(line), 30_000, "probe");
    } finally { await bds.stop(); }
    const [result] = jsonLines<unknown>(bds.log, "LIGHT_DONE");
    expect(result, bds.log.join("\n")).toBeDefined();
    if (process.env.JE2BE_LIGHT_RECORD) writeFileSync(file, JSON.stringify(result, null, 2) + "\n");
    expect(result).toEqual(JSON.parse(readFileSync(file, "utf8")));
  } finally { rmSync(pack, {recursive: true, force: true}); }
}, 120_000);
