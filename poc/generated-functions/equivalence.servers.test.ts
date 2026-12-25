import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Datapacks } from "../../packages/core/src/runtime/datapacks.ts";
import { bundle } from "./bundle.ts";
import type * as Equivalence from "./equivalence.ts";
import { generateFunctions } from "./generate.ts";
import { convertFunctions, functions } from "./workload.ts";

// 差し込んだバンドルを Node で動かす。サーバーは起動しないが、変換に生成データが要るのでこの設定で流す。
let root: string, module: typeof Equivalence, datapacks: Datapacks;
async function load(all: Record<string, readonly string[]>) {
  const {converted} = await convertFunctions(all);
  expect(converted.report.diagnostics).toEqual([]);
  datapacks = {schemaVersion: 1, packs: converted.packs};
  const generated = generateFunctions(converted.packs), file = join(root, "generated.mjs");
  writeFileSync(file, generated.code);
  module.install(await import(pathToFileURL(file).href));
  return generated;
}
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "je2be-generated-"));
  writeFileSync(join(root, "equivalence.mjs"), await bundle("equivalence.ts", []));
  module = await import(pathToFileURL(join(root, "equivalence.mjs")).href);
});
afterAll(() => { rmSync(root, {recursive: true, force: true}); });

describe("generated functions against the interpreter", () => {
  it("has the same results, reports, host operations and budget use for the workload", async () => {
    const generated = await load(functions);
    expect(generated.refused).toEqual([]);
    for (const name of Object.keys(functions).filter(name => !["forever", "branches"].includes(name) && !name.startsWith("fan"))) {
      const id = `bench:${name}`;
      expect(module.observe(datapacks, id, true), id).toEqual(module.observe(datapacks, id, false));
      // コマンドブロックのチェーンから呼ばれたとき。
      const chain = module.observe(datapacks, id, true, 2, true);
      expect(chain, id).toEqual(module.observe(datapacks, id, false, 2, true));
      if (name === "shape") expect(chain.changes.some(line => line.includes("execute if block ~ ~-1 ~ minecraft:stone"))).toBe(true);
    }
  });

  it("stops at the same budget and names the function line", async () => {
    const stopped = (name: string, enabled: boolean) => (module.observe(datapacks, `bench:${name}`, enabled, 1).stopped as unknown as {error: string; budget: {limit: string; origin: object; depth: number}});
    for (const [name, limit] of [["forever", "depth"], ["fan0", "instructions"]] as const) {
      const interpreted = stopped(name, false), code = stopped(name, true);
      expect(interpreted.budget.limit).toBe(limit);
      expect(code.error).toBe(interpreted.error);
      expect(code.budget.limit).toBe(limit);
      // 入口の `function` の 1 命令は、生成コードの外で数える。
      if (limit === "depth") expect(code.budget).toEqual({...interpreted.budget, instructions: interpreted.budget.instructions - 1});
      else expect(code.budget.origin).toMatchObject({function: expect.stringMatching(/^bench:fan/), line: expect.any(Number)});
    }
  });
});
