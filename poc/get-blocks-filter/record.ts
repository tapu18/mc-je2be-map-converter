// #1477: getBlocks の条件が別の種類・状態に一致する組を BDS で測り、results.bedrock.json に書く。
// 実機テストの時間の枠（#1215）のため、全件のテストには入れない。使い方: node poc/get-blocks-filter/record.ts
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { BedrockServer } from "@je2be/bridge";
import { jsonLines } from "../../packages/bridge/src/poc-kit.ts";
import { acquireServerTestLock } from "../../packages/bridge/src/server-test-lock.ts";

const here = dirname(fileURLToPath(import.meta.url));
const release = await acquireServerTestLock();
const pack = mkdtempSync(join(tmpdir(), "je2be-get-blocks-filter-"));
try {
  cpSync(join(here, "pack"), pack, {recursive: true});
  await build({entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/*"]});
  const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 63, 63]});
  try {
    bds.console("scriptevent probe:filter go");
    await bds.waitForLog(line => line.includes('FILTER {"name":"end"'), 180_000, "end");
    const rows = jsonLines(bds.log, "FILTER").slice(0, -1);
    writeFileSync(join(here, "results.bedrock.json"), `[\n${rows.map(row => "  " + JSON.stringify(row)).join(",\n")}\n]\n`);
  } finally { await bds.stop(); }
} finally { rmSync(pack, {recursive: true, force: true}); release(); }
