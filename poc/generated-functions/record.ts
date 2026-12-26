import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
// 使い方: node poc/generated-functions/record.ts [回数]。独立した BDS で測り、results-1594.json に 1 回 1 行で書く。
const count = Number(process.argv[2] ?? 3), root = fileURLToPath(new URL("../../", import.meta.url)), runs: string[] = [];
for (let i = 1; i <= count; i++) {
  const output = `${root}servers/generated-functions-${i}.json`;
  execFileSync("npx", ["vitest", "run", "--config", "vitest.servers.config.ts", "poc/generated-functions/cost.servers.test.ts"], {cwd: root, env: {...process.env, JE2BE_GENERATED_OUTPUT: output}, stdio: "inherit", timeout: 700_000});
  runs.push(readFileSync(output, "utf8"));
}
writeFileSync(new URL("results-1594.json", import.meta.url), `[\n${runs.join(",\n")}\n]\n`);
