import { resolve } from "node:path";
import { clickUiMap } from "./click-ui.ts";
import { blockMap } from "./blocks.ts";
import { circuitMap } from "./circuits.ts";
import { entityMap } from "./entities.ts";
import { advancementMap, representativeMap } from "./advancements.ts";
import { playerMap } from "./players.ts";
import { progressMap } from "./progress.ts";
import { runRepresentativeMap } from "./run.ts";
import { smokeMap } from "./smoke.ts";

if (import.meta.main) {
  const [output, mode, ...rest] = process.argv.slice(2);
  const maps = new Map([
    ["--advancements", advancementMap],
    ["--click-ui", clickUiMap],
    ["--players", playerMap],
    ["--blocks", blockMap],
    ["--progress", progressMap],
    ["--circuits", circuitMap],
    ["--entities", entityMap],
    ["--smoke", smokeMap],
  ]);
  const map = mode ? maps.get(mode) : representativeMap;
  if (!output || !map || rest.length) {
    console.error("usage: node packages/bridge/src/representative-map/main.ts <new-output-directory> [--advancements|--players|--click-ui|--blocks|--progress|--circuits|--entities|--smoke]");
    process.exitCode = 2;
  } else {
    const result = await runRepresentativeMap(map, resolve(output));
    for (const section of result.sections) {
      console.log(`${section.id} ${section.status}${"reason" in section ? ` (${section.reason})` : ""}`);
    }
    console.log(`${result.elapsedMs} ms`);
    if (result.sections.some((section) => section.status === "不一致")) process.exitCode = 1;
  }
}
