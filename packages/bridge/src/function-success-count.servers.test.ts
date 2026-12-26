// How often a command block that calls a function succeeds, the strength its comparator gives (#1666).
import { describe, expect, it } from "vitest";
import { startScenarioJava, loadScenarioDatapack } from "./scenario/datapack.ts";
import { scenarioJavaVersion } from "./scenario/java-version.ts";
import { loadScenarios } from "./scenario/load.ts";
import { javaAction, runJavaSetup } from "./scenario/run-java.ts";

const scenario = loadScenarios().find(({ id }) => id === "convert/function-result-chain")!;
/** Before 1.20.3 each successful line of the function counts too. */
const COUNTS: Record<string, Record<string, number>> = {
  "1.20.2": {
    "function t:two": 3, "function t:empty": 1, "function t:failing": 1, "function t:nest": 4, "function t:ret5": 2, "function t:ret0": 2, "function #t:pair": 6, "function #t:mixed": 4,
    "function t:missing": 0, "execute if score #one cb matches 1 run function t:two": 3, "execute if score #one cb matches 2 run function t:two": 0,
  },
  "1.20.3": {
    "function t:two": 0, "function t:empty": 0, "function t:failing": 0, "function t:nest": 0, "function t:ret5": 1, "function t:ret0": 1, "function #t:pair": 0, "function #t:mixed": 1,
    "function t:missing": 0, "execute if score #one cb matches 1 run function t:two": 0, "execute if score #one cb matches 2 run function t:two": 0,
  },
};

describe("success count of command blocks that call functions (#1666)", () => {
  it.each(Object.keys(COUNTS))("Java %s", async version => {
    const runtime = await scenarioJavaVersion({ version });
    const java = await startScenarioJava(scenario.datapack, runtime);
    try {
      await runJavaSetup(java, scenario, []);
      await loadScenarioDatapack(java, scenario.datapack!, [], runtime);
      for (const action of scenario.actions) await javaAction(java, action, []);
      for (const action of scenario.play!) if ("run" in action) await javaAction(java, action, []);
      await java.waitGameTicks(20);
      const counts: Record<string, number> = {};
      for (const { kind, command, pos } of scenario.actions.flatMap(action => "commandBlocks" in action ? action.commandBlocks : [])) {
        if (kind !== "impulse" || !(command in COUNTS[version]!)) continue;
        counts[command] = Number(/: (\d+)$/.exec((await java.exec(`data get block ${pos.join(" ")} SuccessCount`)).trim())?.[1]);
      }
      expect(counts).toEqual(COUNTS[version]);
    } finally { await java.stop(); }
  });
});
