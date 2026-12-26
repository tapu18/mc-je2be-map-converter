import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildProbe, installPackProbe } from "./pack-probe.ts";
import type { ProbeConfigs } from "./probe-contract.ts";

const snapshot = { mark: "MARK ", scores: ["a"], storage: ["b:c"] };
const configs: ProbeConfigs = {
  "runtime-probe": { sampleLimit: 5 },
  "smoke-corpus": { marker: "MARK ", ticks: 2 },
  "load-tick": { ...snapshot, ticks: 3 },
  "tick-end": { ...snapshot, ticks: 3 },
  "runtime-actions": { ...snapshot, steps: [{ ticks: 1 }], restartMark: "RESTART ", stepProperty: "p", waitPlayers: false, waitFirstStart: true, inTick: false },
  "skip-lines": { mode: "check", mismatch: "BAD ", counts: "COUNTS ", request: "a:b" },
  "reuse-check": { mismatch: "BAD ", counts: "COUNTS ", request: "a:b" },
};

it.each(Object.keys(configs) as (keyof ProbeConfigs)[])("%s shares the runtime of the pack and holds its config", (name) => {
  const code = buildProbe(name, configs[name]);
  const imports = [...code.matchAll(/^import .* from "(.+)";$/gm)].map((match) => match[1]);
  expect(imports).toContain("../main.js");
  // data.js is the pack's converted data, the same module the runtime reads.
  expect(imports.filter((path) => path !== "../main.js" && path !== "../data.js" && path !== "@minecraft/server")).toEqual([]);
  expect(code).not.toContain("PROBE_CONFIG;");
});

it.each(["scripts/main.js", "scripts/rewrites.js"])("loads the original entry %s before the probe and leaves the runtime as built", (entry) => {
  const pack = mkdtempSync(join(tmpdir(), "pack-probe-"));
  try {
    mkdirSync(join(pack, "scripts"));
    writeFileSync(join(pack, "scripts", "main.js"), "// runtime");
    writeFileSync(join(pack, "manifest.json"), JSON.stringify({ modules: [{ type: "data" }, { type: "script", entry }] }));
    installPackProbe(pack, "load-tick", configs["load-tick"]);
    const { modules } = JSON.parse(readFileSync(join(pack, "manifest.json"), "utf8"));
    expect(modules).toEqual([{ type: "data" }, { type: "script", entry: "scripts/probe/load-tick.entry.js" }]);
    expect(readFileSync(join(pack, modules[1].entry), "utf8")).toBe(`import "../${entry.slice("scripts/".length)}";\nimport "./load-tick.js";\n`);
    expect(readFileSync(join(pack, "scripts", "probe", "load-tick.js"), "utf8")).toContain("MARK ");
    expect(readFileSync(join(pack, "scripts", "main.js"), "utf8")).toBe("// runtime");
  } finally { rmSync(pack, { recursive: true, force: true }); }
});
