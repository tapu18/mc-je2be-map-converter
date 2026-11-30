// データパックだけで動く検証用マップ（#361 の扉、#374 の依頼板）を、統合版で確かめる .mcworld にする（#376）。
// 人が入って動かす形なので、tick は止めずに進め、落ち着いた後のスコアを Java と BE で比べる。
// 保存して開き直すと、両版とも load がもう一度動く。その後のスコアも比べる。
// JE2BE_ACCEPTANCE_ARTIFACTS=<ディレクトリ> を付けると、.mcworld とレポートを残す（docs/output-validation.md）。
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import { readNbt, writeNbt } from "@je2be/core";
import { INIT_LOG_MARK, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { BedrockServer } from "./bedrock.ts";
import type { JavaServer } from "./java.ts";
import { paths, repoRoot } from "./paths.ts";
import { waitBedrockTicks } from "./poc-kit.ts";
import { rewriteResources } from "./rewrite-resources.ts";
import { assessComparison, formatDiffs, unexpectedDiffs } from "./scenario/compare.ts";
import { loadScenarioDatapack, startScenarioJava } from "./scenario/datapack.ts";
import { loadScenarios, readGolden } from "./scenario/load.ts";
import { normalizeBedrock, normalizeJava, type RawScores } from "./scenario/normalize.ts";
import { javaAction, javaTicks } from "./scenario/run.ts";
import type { NormalizedState, Scenario } from "./scenario/types.ts";

const cli = join(repoRoot, "packages/converter/src/cli.ts");
/** 仕掛けが落ち着くまでの tick。扉は 5、依頼板は 5 tick で終わる */
const SETTLE = 40;

/** 実時間で増え続けるスコア。人が見るときも値は決まらないので比べない */
const MAPS: { id: string; volatile: string[] }[] = [
  { id: "datapack/gimmick-door", volatile: ["#timer", "#after"] },
  { id: "datapack/gimmick-quest", volatile: ["#timer"] },
];

function renameJavaWorld(world: string, name: string): void {
  const file = join(world, "level.dat");
  const root = readNbt(gunzipSync(readFileSync(file)), "java");
  const data = root.tag.type === "compound" ? root.tag.value.get("Data") : undefined;
  if (data?.type !== "compound") throw new Error("level.dat に Data がない");
  data.value.set("LevelName", { type: "string", value: name });
  writeFileSync(file, gzipSync(writeNbt({ name: root.name, tag: root.tag }, "java")));
}

function settledScores(state: NormalizedState, volatile: string[]): NormalizedState {
  const scores = Object.fromEntries(Object.entries(state.scores ?? {}).map(([objective, rows]) =>
    [objective, Object.fromEntries(Object.entries(rows).filter(([name]) => !volatile.includes(name)))]));
  return { scores };
}

async function javaScores(java: JavaServer, s: Scenario): Promise<NormalizedState> {
  const dump = await java.dump({ scores: true });
  return normalizeJava({ scores: s.observe.scores ?? [] }, { scores: dump.scores ?? [] });
}

async function bedrockScores(bds: BedrockServer, s: Scenario): Promise<NormalizedState> {
  const r = await bds.request<RawScores[]>("scores");
  if (!r.ok || !r.result) throw new Error(`bedrock observation failed: scores: ${r.error ?? "no result"}`);
  return normalizeBedrock({ scores: s.observe.scores ?? [] }, { scores: r.result });
}

function check(label: string, java: NormalizedState, bedrock: NormalizedState, s: Scenario): void {
  const known = Object.fromEntries(Object.entries(s.knownDiffs ?? {}).filter(([path]) => path.startsWith("scores.")));
  const result = assessComparison(java, bedrock, (s.requiredObservations ?? []).filter((p) => p.startsWith("scores.")), known);
  console.log(`${label}: ${JSON.stringify({ java: java.scores, bedrock: bedrock.scores, required: result.required, completeMatch: result.completeMatch })}`);
  expect(result.passed, `${label}: 必須観測の不足・比較不能・差分\n${JSON.stringify(result.checks)}`).toBe(true);
  const unexpected = unexpectedDiffs(result, known);
  expect(unexpected, `${label}: 説明のない差分\n${formatDiffs(unexpected)}`).toEqual([]);
}

describe("datapack client maps", () => {
  beforeAll(async () => {
    await rewriteResources();
    await setupJavaGrammar(javaGrammarSources().find((g) => g.version === "26.3")!);
  }, 600_000);

  for (const m of MAPS) {
    it(`${m.id}: settles and survives save and reload like Java`, async () => {
      const s = loadScenarios().find((x) => x.id === m.id);
      if (!s?.datapack) throw new Error(`${m.id}: データパックのシナリオがない`);
      const golden = readGolden(s);
      if (!golden) throw new Error(`${m.id}: 正解データがない`);
      const name = basename(s.id);
      const work = mkdtempSync(join(paths.servers, "datapack-map-"));
      const log: string[] = [];
      try {
        // ---- Java：データパックを読み込み、tick を進める前のワールドを保存して変換に渡す ----
        let java = await startScenarioJava(s.datapack);
        let javaFirst: NormalizedState;
        let javaReloaded: NormalizedState;
        try {
          await java.exec("tick freeze");
          await javaAction(java, { run: "setworldspawn 0 -60 -3" }, log);
          for (const c of s.setup) await javaAction(java, { run: c }, log);
          await loadScenarioDatapack(java, s.datapack, log);
          await java.dump({});
          cpSync(java.worldDirectory, join(work, "java"), { recursive: true });
          await javaTicks(java, SETTLE);
          javaFirst = await javaScores(java, s);
          await java.dump({});
          java = await java.restart();
          await java.exec("tick freeze");
          await javaTicks(java, SETTLE);
          javaReloaded = await javaScores(java, s);
        } finally {
          await java.stop();
        }
        renameJavaWorld(join(work, "java"), `je2be ${name}`);

        // ---- 変換：利用者と同じ CLI で .mcworld を作る ----
        const archive = join(work, `${name}.mcworld`);
        const result = JSON.parse(execFileSync(process.execPath, [cli, "convert", join(work, "java"), "--out", archive], { encoding: "utf8", timeout: 600_000 })) as { report: string; status: string };
        expect(result.status).toBe("partial");
        const loaded = join(work, "loaded");
        mkdirSync(loaded);
        execFileSync("unzip", ["-q", archive, "-d", loaded]);

        // ---- BE：設定補助なしで開き、落ち着いた後と、保存して開き直した後を見る ----
        let bds = await BedrockServer.start({ world: loaded, worldSettings: "preserve", tickingArea: false });
        let bedrockFirst: NormalizedState;
        let bedrockReloaded: NormalizedState;
        try {
          await bds.waitForLog((l) => l.includes(INIT_LOG_MARK), 30_000, "init pack");
          await waitBedrockTicks(bds, SETTLE);
          bedrockFirst = await bedrockScores(bds, s);
          bds = await bds.restart();
          await waitBedrockTicks(bds, SETTLE);
          bedrockReloaded = await bedrockScores(bds, s);
        } finally {
          await bds.stop();
        }

        const first = settledScores(javaFirst, m.volatile);
        expect(first, `${s.id}: 初回のスコアが元のシナリオと違う`).toEqual(settledScores(golden.state, m.volatile));
        check(`${s.id} first`, first, settledScores(bedrockFirst, m.volatile), s);
        check(`${s.id} reloaded`, settledScores(javaReloaded, m.volatile), settledScores(bedrockReloaded, m.volatile), s);

        const target = process.env.JE2BE_ACCEPTANCE_ARTIFACTS;
        if (target) {
          mkdirSync(target, { recursive: true });
          cpSync(archive, join(target, `${name}.mcworld`), { force: false, errorOnExist: true });
          cpSync(result.report, join(target, `${name}.report.json`), { force: false, errorOnExist: true });
          cpSync(result.report.replace(/\.json$/, ".md"), join(target, `${name}.report.md`), { force: false, errorOnExist: true });
        }
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    }, 600_000);
  }
});
