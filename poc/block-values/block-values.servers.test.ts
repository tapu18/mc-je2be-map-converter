// #1521: BE の動作で、対応表のどの行にもない状態の値になるブロックと、その値の意味。JE2BE_VALUES_RECORD=1 で結果を書き直す。
// 読み方と Java との照合は scenarios/datapack/block-values。
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer, jsonLines } from "@je2be/bridge";

const here = dirname(fileURLToPath(import.meta.url)), file = join(here, "results.json");
type Value = string | number | boolean;
type Seen = Record<string, Record<string, Record<string, Value[]>>>;
const {unmapped} = JSON.parse(readFileSync(join(here, "../pressure-plate/results.json"), "utf8")) as {unmapped: Record<string, {values: Value[]; blocks: string[]}[]>};
const lacks = (state: string, block: string, value: Value) => unmapped[state]!.some(group => group.blocks.includes(block) && group.values.includes(value));

it("records which blocks take state values that the block table lacks", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-values-"));
  try {
    cpSync(join(here, "pack"), pack, {recursive: true});
    await build({entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/*"]});
    const bds = await BedrockServer.start({behaviorPacks: [pack], betaApis: true, tickingArea: [0, 0, 63, 63]});
    try {
      bds.console("scriptevent probe:values");
      await bds.waitForLog(line => /VALUE_(DONE|FAILED)|ran with error/.test(line), 90_000, "probe");
    } finally { await bds.stop(); }
    const [meaning] = jsonLines(bds.log, "VALUE_MEANING"), [defaults] = jsonLines<Record<string, Record<string, Value>>>(bds.log, "VALUE_DEFAULTS");
    expect(meaning, bds.log.join("\n")).toBeDefined();
    const seen: Seen = Object.assign({}, ...jsonLines<Seen>(bds.log, "VALUE_SEEN"));
    // Random ticks decide which values a run sees, so keep only the blocks that took a value outside the table.
    const outside: Record<string, Record<string, string[]>> = {};
    const reached: Record<string, number> = {};
    for (const [scenario, blocks] of Object.entries(seen).sort(([a], [b]) => a < b ? -1 : 1)) {
      outside[scenario] = {};
      for (const [block, states] of Object.entries(blocks).sort(([a], [b]) => a < b ? -1 : 1)) for (const [state, values] of Object.entries(states)) {
        if (values.some(value => lacks(state, block, value))) (outside[scenario][state] ??= []).push(block);
        if (state === "growth") reached[block] = Math.max(reached[block] ?? 0, ...values as number[]);
      }
    }
    // It turns into a torchflower at a random value.
    delete reached.torchflower_crop;
    const result = {defaults, ...meaning, outside, highestGrowth: Object.fromEntries(Object.entries(reached).sort())};
    if (process.env.JE2BE_VALUES_RECORD) writeFileSync(file, JSON.stringify(result, null, 1) + "\n");
    expect(result).toEqual(JSON.parse(readFileSync(file, "utf8")));
  } finally { rmSync(pack, {recursive: true, force: true}); }
}, 150_000);
