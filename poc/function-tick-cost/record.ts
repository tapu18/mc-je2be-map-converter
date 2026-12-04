import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../../", import.meta.url));
const runs: unknown[] = [];
for (let i = 1; i <= 3; i++) {
  const output = fileURLToPath(new URL(`../../servers/function-tick-cost-647-${i}.json`, import.meta.url));
  execFileSync("npx", ["vitest", "run", "--config", "vitest.servers.config.ts", "poc/function-tick-cost/tick-cost.servers.test.ts"], {
    cwd: root, env: {...process.env, JE2BE_TICK_COST_OUTPUT: output}, stdio: "inherit", timeout: 1_900_000,
  });
  runs.push(JSON.parse(readFileSync(output, "utf8")));
  writeFileSync(new URL("results-647.json", import.meta.url), JSON.stringify({issue: 647, baseline: "results.json", runs}, null, 2) + "\n");
}
