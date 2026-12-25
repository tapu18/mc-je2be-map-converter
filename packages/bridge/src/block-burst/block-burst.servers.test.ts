// 小さい範囲の clone・fill を同じ tick に約 760 行・約 2,300 行続ける関数（#1511）を、Java と変換後の BDS で突き合わせる。
// 正解データは JE2BE_RECORD=1 で記録し直す。
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { runRepresentativeMap } from "../representative-map/run.ts";
import { blockBurstMap, rotateLines } from "./block-burst.ts";

test.each([[1, 750], [3, 2_250]] as const)("%i calls of a function with hundreds of clone and fill lines in one tick match Java", async (calls, lines) => {
  expect(calls * rotateLines).toBeGreaterThanOrEqual(lines);
  const golden = new URL(`./block-burst-${calls}.java.json`, import.meta.url);
  const temporary = mkdtempSync(join(tmpdir(), "je2be-block-burst-"));
  try {
    const output = join(temporary, "out");
    // 2 回目は、関数の行を復元した後の呼び出しになる。
    const result = await runRepresentativeMap(blockBurstMap(calls, 2), output);
    const java = readFileSync(join(output, "java.json"), "utf8");
    if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, java);
    expect(JSON.parse(java)).toEqual(JSON.parse(readFileSync(golden, "utf8")));

    const section = result.sections[0]!;
    if (!("checkpoints" in section)) throw new Error(JSON.stringify(section));
    // 呼び出しの tick だけ命令が多い。止まった tick は記録に残らない。
    const heavy = section.tickSamples.filter(([, , , instructions]) => instructions >= lines);
    console.log(`block-burst ${calls}: ${section.status} runTick ms ${JSON.stringify(heavy.map(([, run]) => run))}`);
    for (const { id, comparison } of section.checkpoints) {
      expect(comparison, `${id}\n${JSON.stringify(comparison.diffs, null, 2)}`).toMatchObject({ passed: true, completeMatch: true });
    }
    expect(heavy).toHaveLength(2);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}, 600_000);
