import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths } from "@je2be/bridge";
import { toCommandIR, type ParsedNode } from "@je2be/core";
import { SCRIPT_API_VERSION } from "@je2be/converter";

/** Java before 26.1 has the literals `daytime` and `day`; the 26.3 grammar parses `daytime` as a timeline instead. */
function timeQuery(option: string) {
  const source = `time query ${option}`;
  const nodes: ParsedNode[] = [
    {kind: "literal", name: "time", start: 0, end: 4},
    {kind: "literal", name: "query", start: 5, end: 10},
    {kind: "literal", name: option, start: 11, end: source.length},
  ];
  return toCommandIR(source, nodes);
}

// BE's runCommand returns the success count, so a delegated `time query` stored 1 (#737). The runtime answers it.
it("answers time query from the runtime tick and BE's world time on BDS", async () => {
  const pack = mkdtempSync(join(paths.servers, "time-query-test-"));
  try {
    mkdirSync(join(pack, "scripts"));
    cpSync(new URL("../pack/scripts/main.js", import.meta.url), join(pack, "scripts/main.js"));
    writeFileSync(join(pack, "scripts/data.js"), "export const objectives = []; export const entities = [];\n");
    writeFileSync(join(pack, "scripts/storage.js"), "export const storage = [];\n");
    writeFileSync(join(pack, "scripts/datapacks.js"), "export const datapacks = {schemaVersion: 1, packs: []};\n");
    writeFileSync(join(pack, "scripts/probe.js"), `
import { world } from "@minecraft/server";
import { RuntimeSession } from "./main.js";
world.afterEvents.worldLoad.subscribe(() => {
  try {
    world.gameRules.doDayLightCycle = false;
    world.setAbsoluteTime(5 * 24000 + 13000);
    const session = new RuntimeSession();
    const run = ir => session.execute(ir).core;
    const [gametime, daytime, day] = ${JSON.stringify(["gametime", "daytime", "day"].map(timeQuery))};
    const before = run(gametime);
    for (let i = 0; i < 3; i++) for (const _ of session.state.schedule.advanceTick());
    console.warn("TIME_PROBE " + JSON.stringify({before, after: run(gametime), daytime: run(daytime), day: run(day)}));
  } catch (error) { console.warn("TIME_PROBE_ERROR " + error + " " + error.stack); }
});
`);
    writeFileSync(join(pack, "manifest.json"), JSON.stringify({
      format_version: 2,
      header: {name: "time query test", description: "time query probe", uuid: "5b0f6c43-2f1e-4b8f-9d0e-737a1c2b3d4e", version: [0, 1, 0], min_engine_version: [1, 26, 60]},
      modules: [{type: "script", language: "javascript", uuid: "8c1d2e3f-4a5b-4c6d-8e7f-737b2c3d4e5f", version: [0, 1, 0], entry: "scripts/probe.js"}],
      dependencies: [{module_name: "@minecraft/server-ui", version: "2.0.0"}, {module_name: "@minecraft/server", version: SCRIPT_API_VERSION}],
    }));
    const bds = await BedrockServer.start({behaviorPacks: [pack]});
    try {
      const line = await bds.waitForLog(line => line.includes("TIME_PROBE ") || line.includes("TIME_PROBE_ERROR "), 30_000, "time probe");
      if (line.includes("TIME_PROBE_ERROR ")) throw Error(line);
      expect(JSON.parse(line.split("TIME_PROBE ")[1]!)).toEqual({
        before: {success: true, result: 0},
        after: {success: true, result: 3},
        daytime: {success: true, result: 13000},
        day: {success: true, result: 5},
      });
    } finally { await bds.stop(); }
  } finally { rmSync(pack, {recursive: true, force: true}); }
});
