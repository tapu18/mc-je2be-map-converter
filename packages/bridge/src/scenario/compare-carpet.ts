// Usage: node packages/bridge/src/scenario/compare-carpet.ts [scenario-id ...]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { JavaServer } from "../java.ts";
import { repoRoot } from "../paths.ts";
import { loadScenarios } from "./load.ts";
import { runJava } from "./run.ts";

const config = JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as {
  java: { version: string };
  carpet: { minecraftVersion: string; mod: { version: string } };
};
if (config.java.version !== config.carpet.minecraftVersion) {
  throw new Error(`Java ${config.java.version} and Carpet's Java ${config.carpet.minecraftVersion} must be the same version`);
}

// プレイヤー付きシナリオは Vanilla で実行できないため、同値性の根拠に含めない。作品の版（java）のシナリオは固定版で動かない。
const scenarios = loadScenarios().filter(s => !s.players?.length && !s.java);
const ids = new Set(process.argv.slice(2));
const selected = ids.size ? scenarios.filter(({ id }) => ids.has(id)) : scenarios;
if (!selected.length || (ids.size && selected.length !== ids.size)) {
  throw new Error(`Invalid scenario selection: ${[...ids].join(", ")}`);
}

async function startCarpet(options: Parameters<typeof JavaServer.startCarpet>[0]): Promise<JavaServer> {
  const java = await JavaServer.startCarpet(options);
  // Fabric can start without the mod. Verify the loaded mod list before running the scenario.
  if (java.log.some(line => line.trim() === `- carpet ${config.carpet.mod.version}`)) return java;
  await java.stop();
  throw new Error(`Carpet ${config.carpet.mod.version} did not load`);
}

for (const scenario of selected) {
  const { id } = scenario;
  let server = "vanilla";
  try {
    const { state: vanilla } = await runJava(scenario);
    server = "carpet";
    const { state: carpet } = await runJava(scenario, undefined, startCarpet);
    // The two runs use the same Java observations. BE tolerances and knownDiffs do not apply.
    const match = isDeepStrictEqual(vanilla, carpet);
    console.log(JSON.stringify(match ? { id, match } : { id, match, vanilla, carpet }));
  } catch (error) {
    process.exitCode = 1;
    console.error(`${id} (${server}):`, error);
    console.log(JSON.stringify({ id, error: server }));
  }
}
