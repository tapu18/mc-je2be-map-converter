import { resolve } from "node:path";
import { blockMap } from "./blocks.ts";
import { runRepresentativeMap } from "./run.ts";
import { smokeMap } from "./smoke.ts";

if (import.meta.main) {
  const [output, mode, ...rest] = process.argv.slice(2);
  if (!output || (mode && mode !== "--smoke") || rest.length) {
    console.error("usage: node packages/bridge/src/representative-map/main.ts <new-output-directory> [--smoke]");
    process.exitCode = 2;
  } else {
    const result = await runRepresentativeMap(mode === "--smoke" ? smokeMap : blockMap, resolve(output));
    for (const section of result.sections) {
      console.log(`${section.id} ${section.status}${"reason" in section ? ` (${section.reason})` : ""}`);
    }
    console.log(`${result.elapsedMs} ms`);
    if (result.sections.some((section) => section.status === "不一致")) process.exitCode = 1;
  }
}
