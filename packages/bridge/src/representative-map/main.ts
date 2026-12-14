import { resolve } from "node:path";
import { clickUiMap } from "./click-ui.ts";
import { dataMap } from "./data-room.ts";
import { representativeMap, rewardMap } from "./reward-room.ts";
import { blockMap } from "./blocks.ts";
import { circuitMap } from "./circuits.ts";
import { entityMap } from "./entities.ts";
import { advancementMap } from "./advancements.ts";
import { playerMap } from "./players.ts";
import { progressMap } from "./progress.ts";
import { exportRepresentativeMap, runRepresentativeMap } from "./run.ts";
import { smokeMap } from "./smoke.ts";

if (import.meta.main) {
  const [output, mode, ...rest] = process.argv.slice(2);
  const maps = new Map([
    ["--data-room", dataMap],
    ["--reward-room", rewardMap],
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
  if (output === "--export") {
    // #421: only build and convert the full map for a real client; no Java recording or BDS comparison.
    const [target, ...extra] = [mode, ...rest];
    if (!target || target.startsWith("--") || extra.length) {
      console.error("usage: node packages/bridge/src/representative-map/main.ts --export <new-output.mcworld>");
      process.exitCode = 2;
    } else {
      const report = await exportRepresentativeMap(representativeMap, resolve(target));
      console.log(JSON.stringify({ world: resolve(target), report: report.path, status: report.status, warnings: report.warnings, codes: report.codes, unclassified: report.unclassified.length }, null, 2));
      if (report.unclassified.length) process.exitCode = 1;
    }
  } else if (!output || !map || rest.length) {
    console.error("usage: node packages/bridge/src/representative-map/main.ts <new-output-directory> [--data-room|--reward-room|--advancements|--players|--click-ui|--blocks|--progress|--circuits|--entities|--smoke]\n       node packages/bridge/src/representative-map/main.ts --export <new-output.mcworld>");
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
