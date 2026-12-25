// 密結合な統合シナリオ（#1135）を Java と変換後の BDS で動かし、全観測点を突き合わせる。
// 正解データは JE2BE_RECORD=1 で記録し直す。
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConvertReport } from "@je2be/converter";
import { expect, test } from "vitest";
import { runRepresentativeMap } from "../representative-map/run.ts";
import type { NormalizedState } from "../scenario/types.ts";
import { BEATS, chainRoutes, coupledTickMap, coupledTickSize } from "./coupled-tick.ts";
import { activeTicks } from "./measure.ts";

const golden = new URL("./coupled-tick.java.json", import.meta.url);

test("a coupled tick of functions, entities, macros, command-block chains and schedule matches Java", async () => {
  expect(coupledTickSize.lines).toBeGreaterThanOrEqual(100);
  const temporary = mkdtempSync(join(tmpdir(), "je2be-coupled-tick-"));
  try {
    const output = join(temporary, "out");
    const result = await runRepresentativeMap(coupledTickMap(), output);
    const recorded = readFileSync(join(output, "java.json"), "utf8");
    if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, recorded);
    const java = JSON.parse(recorded) as [{ checkpoints: { id: string; state: NormalizedState }[] }];
    expect(java).toEqual(JSON.parse(readFileSync(golden, "utf8")));

    // 8拍すべてが動き、各段が1拍に1回ずつ記録したこと。
    const state = java[0].checkpoints.at(-1)!.state;
    const { trace, done } = state.storage!["ct:state"] as { trace: { from: string }[]; done: number };
    expect(done).toBe(1);
    expect(trace.map(({ from }) => from)).toEqual(
      [...Array(BEATS).keys()].flatMap((beat) => ["main", "scan", "tail", ...beat ? ["check"] : [], "echo", "pick", "tally", "bus"]).concat("stop", "check"));

    // 即時・後回し・BE のままのチェーンが混ざっていること。
    const report = JSON.parse(readFileSync(join(output, "bedrock-world.report.json"), "utf8")) as ConvertReport;
    expect(Object.fromEntries(report.commands!.chains.filter(({ blocks }) => blocks.length > 1)
      .map(({ head, status, deferred }) => [head.pos.join(","), { status, deferred: deferred === true }]))).toEqual(chainRoutes);

    const section = result.sections[0]!;
    if (!("checkpoints" in section)) throw new Error(JSON.stringify(section));
    const active = activeTicks(section.tickSamples);
    console.log(`coupled-tick: ${section.status} ${JSON.stringify(coupledTickSize)} [run, commit, instructions, branches, max branches] ${JSON.stringify(active)}`);
    for (const { id, comparison } of section.checkpoints) {
      expect(comparison, `${id}\n${JSON.stringify(comparison.diffs, null, 2)}`).toMatchObject({ passed: true, completeMatch: true });
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}, 600_000);

// 分岐の上限が 250 だったときは、83体から正しく動く処理を止めていた（#1242、#1364）。上限を差し替えずに動かす。
test("83 coupled units match Java within the product's own limits", async () => {
  const temporary = mkdtempSync(join(tmpdir(), "je2be-coupled-tick-83-"));
  try {
    const section = (await runRepresentativeMap(coupledTickMap(83), join(temporary, "out"))).sections[0]!;
    if (!("checkpoints" in section)) throw new Error(JSON.stringify(section));
    const active = activeTicks(section.tickSamples);
    console.log(`coupled-tick 83: ${section.status} [run, commit, instructions, branches, max branches] ${JSON.stringify(active)}`);
    expect(Math.max(...active.map((sample) => sample.at(-1)!))).toBeGreaterThan(250);
    for (const { id, comparison } of section.checkpoints) {
      expect(comparison, `${id}\n${JSON.stringify(comparison.diffs, null, 2)}`).toMatchObject({ passed: true, completeMatch: true });
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}, 600_000);
