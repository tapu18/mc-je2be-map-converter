import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import type { ProbeConfigs } from "./probe-contract.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const sources = "packages/runtime-host/src/probe/";

/** Bundle one typed probe. It keeps importing the pack's own runtime, so it shares the live session and hooks. */
export function buildProbe<K extends keyof ProbeConfigs>(name: K, config: ProbeConfigs[K]): string {
  const result = buildSync({
    absWorkingDir: root, entryPoints: [`${sources}${name}.ts`], bundle: true, format: "esm", platform: "neutral", target: "es2022",
    external: ["@minecraft/server", "../main.js", "../data.js"], define: { PROBE_CONFIG: JSON.stringify(config) }, write: false, metafile: true, logLevel: "silent",
  });
  // A copy of a runtime module would have its own state and silently observe nothing. data.js is the pack's converted data (#1300).
  const copied = Object.keys(result.metafile.inputs).filter(input => !input.startsWith(sources) && input !== "<define:PROBE_CONFIG>");
  if (copied.length) throw Error(`probe ${name} must import the runtime from ../main.js, not ${copied.join(", ")}`);
  return result.outputFiles[0]!.text;
}

/**
 * Add a probe to a generated je2be_init pack without touching its runtime: a new entry loads the original entry
 * (the runtime, or the Bedrock rewrites that import it) and then the probe, before the world loads.
 */
export function installPackProbe<K extends keyof ProbeConfigs>(packDir: string, name: K, config: ProbeConfigs[K]): void {
  const file = join(packDir, "manifest.json");
  const manifest = JSON.parse(readFileSync(file, "utf8")) as { modules: { type: string; entry: string }[] };
  const script = manifest.modules.find(({ type }) => type === "script");
  if (!script?.entry.startsWith("scripts/")) throw Error(`script entry missing: ${file}`);
  const dir = join(packDir, "scripts", "probe");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.js`), buildProbe(name, config));
  writeFileSync(join(dir, `${name}.entry.js`), `import ${JSON.stringify(`../${script.entry.slice("scripts/".length)}`)};\nimport "./${name}.js";\n`);
  script.entry = `scripts/probe/${name}.entry.js`;
  writeFileSync(file, JSON.stringify(manifest, null, 2));
}
