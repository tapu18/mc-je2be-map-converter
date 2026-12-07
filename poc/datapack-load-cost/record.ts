import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
// Usage: node poc/datapack-load-cost/record.ts <label> <lines,...> [runs]. Writes results-<label>.json.
// Each size and run uses a new BDS process and world; sizes run in the given order.
const [label = "", lines = "", runs = "3"] = process.argv.slice(2);
if (!/^[a-z0-9-]+$/.test(label) || !/^\d+(,\d+)*$/.test(lines) || !/^\d+$/.test(runs)) throw Error("usage: record.ts <label> <lines,...> [runs]");
const root = fileURLToPath(new URL("../../", import.meta.url));
const output = fileURLToPath(new URL(`../../servers/datapack-load-cost-${label}.json`, import.meta.url));
execFileSync("npx", ["vitest", "run", "--config", "vitest.servers.config.ts", "poc/datapack-load-cost/load-cost.servers.test.ts"], {
  cwd: root, env: {...process.env, JE2BE_LOAD_COST_OUTPUT: output, JE2BE_LOAD_COST_LINES: lines, JE2BE_LOAD_COST_RUNS: runs}, stdio: "inherit", timeout: 7_300_000,
});
writeFileSync(new URL(`results-${label}.json`, import.meta.url), readFileSync(output, "utf8"));
