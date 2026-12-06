import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { formatRecord } from "./compact.ts";
// Usage: node poc/function-tick-cost/record-entity.ts <label> [runs]. Writes results-entity-<label>.json (#663).
const label = process.argv[2] ?? "";
const count = Number(process.argv[3] ?? 3);
if (!/^\d+(-[a-z]+)?$/.test(label) || !Number.isInteger(count) || count < 1) throw Error("usage: record-entity.ts <label> [runs]");
const root = fileURLToPath(new URL("../../", import.meta.url));
const runs: unknown[] = [];
for (let i = 1; i <= count; i++) {
  const output = fileURLToPath(new URL(`../../servers/entity-cost-${label}-${i}.json`, import.meta.url));
  execFileSync("npx", ["vitest", "run", "--config", "vitest.servers.config.ts", "poc/function-tick-cost/entity-cost.servers.test.ts"], {
    cwd: root, env: {...process.env, JE2BE_ENTITY_COST_OUTPUT: output}, stdio: "inherit", timeout: 1_900_000,
  });
  runs.push(JSON.parse(readFileSync(output, "utf8")));
  writeFileSync(new URL(`results-entity-${label}.json`, import.meta.url), formatRecord({label, runs}));
}
