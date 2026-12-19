import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, cpus, platform, release, totalmem, loadavg } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer } from "@je2be/bridge";

type Sample = {tick: number; gap: number; intervalMs: number; ms: number; reads: number; writes: number; deletes: number; units: number; readMs: number; serializeMs: number; splitMs: number; writeMs: number; deleteMs: number; serialized: number};
const here = new URL("./", import.meta.url);
const sizes = [
  {name: "empty", objectives: 0, holders: 0, storageBytes: 0},
  {name: "small", objectives: 12, holders: 18, storageBytes: 45060},
  {name: "scores", objectives: 120, holders: 180, storageBytes: 0},
  {name: "storage", objectives: 0, holders: 0, storageBytes: 450609},
  {name: "combined", objectives: 120, holders: 180, storageBytes: 450609},
];
const cases = [
  ...sizes.flatMap(size => (size.storageBytes ? [false, true] : [false]).map(changing => ({...size, changing, schedule: false, id: `${size.name}-${changing ? "changing" : "unchanged"}`}))),
  // The schedule clock advances every tick as in the product's tick loop; scores and storage stay unchanged (#573).
  {...sizes[1]!, changing: false, schedule: true, id: "small-schedule"},
  // A larger index: the cost of an idle tick must not follow the number of objectives (#877).
  {...sizes[2]!, changing: false, schedule: true, id: "scores-schedule"},
];
const stats = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return {mean: values.reduce((a, b) => a + b, 0) / values.length, p50: sorted[Math.ceil(values.length * .5) - 1], p95: sorted[Math.ceil(values.length * .95) - 1], max: sorted.at(-1)};
};
it("measures unchanged, single-value and schedule commits in BDS and verifies restored state (#401, #573)", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-commit-cost-"));
  mkdirSync(join(pack, "scripts"));
  const manifest = JSON.parse(readFileSync(new URL("../repeat-performance/pack/manifest.json", here), "utf8"));
  manifest.header.name = "State commit cost probe";
  manifest.header.uuid = "4a3b0401-768b-4d8b-a633-cfddafaa64fd";
  manifest.modules[0].uuid = "4440f416-6397-4c44-80a4-f8d71248f333";
  writeFileSync(join(pack, "manifest.json"), JSON.stringify(manifest));
  await build({entryPoints: [new URL("probe.ts", here).pathname], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", platform: "neutral", target: "es2022", external: ["@minecraft/server"]});
  const config = JSON.parse(readFileSync(new URL("../../tools/servers.json", here), "utf8"));
  const results = {
    date: new Date().toISOString(),
    environment: {bedrock: config.bedrock.version, node: process.version, os: `${platform()} ${release()}`, cpu: cpus()[0]?.model, logicalCpus: cpus().length, memoryBytes: totalmem()},
    method: {samples: 100, warmup: 10, timerResolutionMs: 1, scheduleFrozen: "except *-schedule", mutationOutsideTimer: true, initialCommitOutsideTimer: true},
    runs: [] as Record<string, unknown>[],
  };
  let bds: BedrockServer | undefined;
  try {
    bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: false});
    expect(bds.log.some(line => line.includes(`Version: ${config.bedrock.version}`))).toBe(true);
    for (const {id, changing, schedule, ...size} of cases) {
      const startLog = bds.log.length;
      const startLoad = loadavg();
      bds.console(`scriptevent je2be:commit-cost ${JSON.stringify({id, ...size, changing, schedule, samples: results.method.samples, warmup: results.method.warmup})}`);
      await bds.waitForLog(line => line.includes(`COMMIT_DONE {"id":"${id}"`) || line.includes("COMMIT_ERROR"), 180000, id);
      const logs = bds.log.slice(startLog);
      expect(logs.filter(line => line.includes("COMMIT_ERROR"))).toEqual([]);
      const decode = (label: string) => logs.filter(line => line.includes(label)).map(line => JSON.parse(line.slice(line.indexOf(label) + label.length)));
      const samples: Sample[] = decode("COMMIT_SAMPLES ").flatMap(row => row.samples);
      const metadata = decode("COMMIT_META ")[0];
      expect(samples).toHaveLength(results.method.samples);
      expect(samples.every(s => s.gap === 1 && s.ms >= 0)).toBe(true);
      // #573: an unchanged commit reads only the marker; a change writes only the changed unit.
      // #877: when only the schedule clock moved, one property is written and no unit or index.
      expect(samples.every(s => changing ? s.writes > 0 && s.deletes > 0 && s.units === 1
        : s.writes === (schedule ? 1 : 0) && s.deletes === 0 && s.units === 0)).toBe(true);
      expect(samples.every(s => s.reads === 1 && s.serialized === (changing ? 2 : 1))).toBe(true);
      expect(decode("COMMIT_DONE ")[0]).toEqual({id, scoresEqual: true, storageEqual: true, scheduleEqual: true});
      const series = (field: keyof Sample) => stats(samples.map(s => s[field]));
      results.runs.push({id, ...size, changing, schedule, metadata, startLoad, commitMs: series("ms"), intervalMs: series("intervalMs"), reads: series("reads"), writes: series("writes"), deletes: series("deletes"), units: series("units"),
        breakdownMs: {read: series("readMs"), serialize: series("serializeMs"), split: series("splitMs"), write: series("writeMs"), delete: series("deleteMs")}, samples});
    }
    expect(bds.log.filter(line => /\[Scripting\].*(?:ERROR|watchdog)/i.test(line))).toEqual([]);
    // CI verifies semantics without replacing the committed local measurement.
    if (process.env.JE2BE_COMMIT_COST_OUTPUT) writeFileSync(process.env.JE2BE_COMMIT_COST_OUTPUT, JSON.stringify(results, null, 2) + "\n");
    console.log(JSON.stringify(results.runs.map(({samples, ...run}) => run), null, 2));
  } finally { if (bds) await bds.stop(); rmSync(pack, {recursive: true, force: true}); }
}, 600_000);
