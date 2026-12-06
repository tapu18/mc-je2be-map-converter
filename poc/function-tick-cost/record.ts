import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { formatRecord } from "./compact.ts";
// Usage: node poc/function-tick-cost/record.ts <label> [runs]. Writes results-<label>.json, e.g. results-648-before.json.
const label = process.argv[2] ?? "";
const count = Number(process.argv[3] ?? 3);
if (!/^\d+(-[a-z]+)?$/.test(label) || !Number.isInteger(count) || count < 1) throw Error("usage: record.ts <label> [runs]");
const root = fileURLToPath(new URL("../../", import.meta.url));
const runs: unknown[] = [];
for (let i = 1; i <= count; i++) {
  const output = fileURLToPath(new URL(`../../servers/function-tick-cost-${label}-${i}.json`, import.meta.url));
  execFileSync("npx", ["vitest", "run", "--config", "vitest.servers.config.ts", "poc/function-tick-cost/tick-cost.servers.test.ts"], {
    cwd: root, env: {...process.env, JE2BE_TICK_COST_OUTPUT: output}, stdio: "inherit", timeout: 1_900_000,
  });
  runs.push(JSON.parse(readFileSync(output, "utf8")));
  writeFileSync(new URL(`results-${label}.json`, import.meta.url), formatRecord({label, runs}));
}
