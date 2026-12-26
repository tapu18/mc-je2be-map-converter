import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Datapacks } from "../../packages/core/src/runtime/datapacks.ts";
import { bundle } from "./bundle.ts";
import type * as Equivalence from "./equivalence.ts";
import { generateFunctions } from "./generate.ts";
import type { Mode } from "./runtime.ts";
import { convertFunctions, functions } from "./workload.ts";

// 差し込んだバンドルを Node で動かす。サーバーは起動しないが、変換に生成データが要るのでこの設定で流す。
const modes = ["generated", "closure"] as const;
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
      const plain = module.observe(datapacks, id, "interpreted"), chain = module.observe(datapacks, id, "interpreted", 2, true);
      for (const mode of modes) {
        expect(module.observe(datapacks, id, mode), `${id} ${mode}`).toEqual(plain);
        // コマンドブロックのチェーンから呼ばれたとき。
        const chained = module.observe(datapacks, id, mode, 2, true);
        expect(chained, `${id} ${mode}`).toEqual(chain);
        if (name === "shape") expect(chained.changes.some(line => line.includes("execute if block ~ ~-1 ~ minecraft:stone"))).toBe(true);
      }
    }
  });

  it("assembles the same lines into closures as the generator writes as code", async () => {
    const generated = await load(functions), closures = module.assembleAll(datapacks);
    expect(closures).toEqual({kinds: generated.kinds, reasons: generated.reasons, refused: generated.refused.map(({id}) => id).sort()});
  });

  it("stops at the same budget and names the function line", async () => {
    const stopped = (name: string, mode: Mode) => (module.observe(datapacks, `bench:${name}`, mode, 1).stopped as unknown as {error: string; budget: {limit: string; origin: object; depth: number}});
    for (const mode of modes) for (const [name, limit] of [["forever", "depth"], ["fan0", "instructions"]] as const) {
      const interpreted = stopped(name, "interpreted"), code = stopped(name, mode);
      expect(interpreted.budget.limit).toBe(limit);
      expect(code.error).toBe(interpreted.error);
      expect(code.budget.limit).toBe(limit);
      // 入口の `function` の 1 命令は、生成コードの外で数える。
      if (limit === "depth") expect(code.budget).toEqual({...interpreted.budget, instructions: interpreted.budget.instructions - 1});
      else expect(code.budget.origin).toMatchObject({function: expect.stringMatching(/^bench:fan/), line: expect.any(Number)});
    }
  });
});
