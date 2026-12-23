// 密結合な統合シナリオ（#1135）を、ユニットの数を変えて Java と BDS で動かし、tick ごとの消費と時間を JSON で出す。
// node packages/bridge/src/coupled-tick/measure.ts 12 24 48
// --lines：関数の行と処理の種類ごとの時間も、200命令以上の tick の合計で出す（計時の分だけ遅くなる）。--branches=<n>：tick の分岐上限を差し替える（#1242）。
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { defaultExecutionBudget } from "@je2be/core/host";
import type { TickSample } from "../probe-contract.ts";
import { runRepresentativeMap } from "../representative-map/run.ts";
import { coupledTickMap } from "./coupled-tick.ts";

/** 仕掛けが動いた tick の [runTick ms, 確定 ms, 命令数, 分岐数, 1回の実行の最大の分岐数]。待機中の tick は毎回同じ少ない命令数。 */
export function activeTicks(samples: TickSample[]): number[][] {
  const idle = Math.min(...samples.map((sample) => sample[3]));
  return samples.filter((sample) => sample[3] > 3 * idle).map(([, ...cost]) => cost);
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { lines: { type: "boolean" }, branches: { type: "string" } } });
  const probe = { ...values.lines && { lines: 200 }, ...values.branches && { budget: { ...defaultExecutionBudget, branches: Number(values.branches) } } };
  for (const units of positionals.map(Number)) {
    const temporary = mkdtempSync(join(tmpdir(), "je2be-coupled-measure-"));
    const output = join(temporary, "out");
    const stopped = () => {
      const log = join(output, "bedrock.log");
      return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line.includes("tick stopped")) : [];
    };
    try {
      const result = await runRepresentativeMap(coupledTickMap(units), output, probe);
      const section = result.sections[0]!;
      if (!("checkpoints" in section)) throw new Error(JSON.stringify(section));
      console.log(JSON.stringify({ units, status: section.status, active: activeTicks(section.tickSamples), stopped: stopped(),
        ...values.lines && { lines: section.tickLines }, diffs: section.checkpoints.flatMap(({ comparison }) => comparison.diffs.map(({ path }) => path)) }));
    } catch (error) {
      console.log(JSON.stringify({ units, error: String(error), stopped: stopped() }));
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  }
}
