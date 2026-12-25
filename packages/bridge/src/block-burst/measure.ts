// clone・fill を続ける関数（#1511）を BDS で動かし、呼び出しの tick の時間と、行の種類ごとの内訳を出す。
// node packages/bridge/src/block-burst/measure.ts <同じ tick の回数 1|3> [--presses=<n>] [--lines]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { TickLines } from "../probe-contract.ts";
import { runRepresentativeMap } from "../representative-map/run.ts";
import { blockBurstMap } from "./block-burst.ts";

/** 関数の行ごとの内訳を、処理の種類ごとにまとめる。 */
function byPart(sections: TickLines[]): Record<string, [ms: number, calls: number]> {
  const total: Record<string, [number, number]> = {};
  for (const [key, [ms, calls]] of sections.flatMap((lines) => Object.entries(lines))) {
    const part = key.slice(key.indexOf(" ") + 1), entry = total[part] ??= [0, 0];
    entry[0] += ms; entry[1] += calls;
  }
  return Object.fromEntries(Object.entries(total).sort(([, [a]], [, [b]]) => b - a));
}

const { values, positionals } = parseArgs({ allowPositionals: true, options: { lines: { type: "boolean" }, presses: { type: "string", default: "1" } } });
const temporary = mkdtempSync(join(tmpdir(), "je2be-block-burst-"));
const output = join(temporary, "out");
try {
  const result = await runRepresentativeMap(blockBurstMap(positionals[0] === "3" ? 3 : 1, Number(values.presses)), output, values.lines ? { lines: 200 } : {});
  const section = result.sections[0]!;
  if (!("checkpoints" in section)) throw new Error(JSON.stringify(section));
  console.log(JSON.stringify({ status: section.status, heavy: section.tickSamples.filter(([, run]) => run > 50).map(([, ...cost]) => cost),
    ...values.lines && { parts: byPart(section.tickLines) },
    diffs: section.checkpoints.flatMap(({ id, comparison }) => comparison.diffs.slice(0, 8).map((diff) => ({ id, ...diff }))) }, null, 1));
} finally {
  for (const line of readFileSync(join(output, "bedrock.log"), "utf8").split("\n")) if (/tick stopped|slow tick|unsupported/.test(line)) console.log(line);
  rmSync(temporary, { recursive: true, force: true });
}
