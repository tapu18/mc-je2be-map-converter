// スコア・storage・NBT の命令を機械で作り、Java と中核のランタイムの差を探す（#1494、docs/command-fuzz.md）。
//   npm run fuzz:commands -- [--seed 1] [--count 1000] [--only <列の番号>] [--record <記録.json>] [--replay <記録.json>] [--out <差.json>]
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { JavaServer, paths } from "../packages/bridge/src/index.ts";
import { acquireServerTestLock } from "../packages/bridge/src/server-test-lock.ts";
import { CommandParser } from "../packages/core/src/index.ts";
import { FuzzComparer, scoreValue, type Difference, type JavaStep } from "./command-fuzz-compare.ts";
import { generateSequence, OBJECTIVES, resultHolder, successHolder, type FuzzSequence } from "./command-fuzz-generate.ts";

interface Recording { version: string; seed: number; sequences: FuzzSequence[]; java: JavaStep[][] }

async function record(sequences: readonly FuzzSequence[]): Promise<JavaStep[][]> {
  const release = await acquireServerTestLock();
  try {
    const java = await JavaServer.start({ forceload: [0, 0, 0, 0] });
    try {
      for (const objective of OBJECTIVES) await java.exec(`scoreboard objectives add ${objective} dummy`);
      const started = Date.now(), recorded: JavaStep[][] = [];
      const score = (holder: string, objective: string) => java.exec(`scoreboard players get ${holder} ${objective}`);
      for (const sequence of sequences) {
        const steps: JavaStep[] = [];
        for (const [i, { wrapped }] of sequence.steps.entries()) {
          const response = await java.exec(wrapped);
          const step: JavaStep = { response, result: await score(resultHolder(sequence.index, i), "r"), success: await score(successHolder(sequence.index, i), "r") };
          if (sequence.kind === "storage") step.storage = await java.exec(`data get storage ${sequence.storage}`);
          else {
            step.scores = [];
            for (const holder of sequence.holders) step.scores.push(await score(holder, "f"));
          }
          steps.push(step);
        }
        recorded.push(steps);
      }
      console.log(`Java での実行: ${sequences.length} 列、${((Date.now() - started) / 1000).toFixed(1)} 秒`);
      return recorded;
    } finally { await java.stop(); }
  } finally { release(); }
}

const { values } = parseArgs({ options: {
  seed: { type: "string", default: "1" }, count: { type: "string", default: "1000" }, only: { type: "string" },
  record: { type: "string" }, replay: { type: "string" }, out: { type: "string" },
} });
const integer = (name: string, text: string): number => {
  if (!/^\d+$/.test(text)) throw new Error(`--${name} は 0 以上の整数: ${text}`);
  return Number(text);
};

const started = Date.now();
const { java: { version } } = JSON.parse(readFileSync(new URL("./servers.json", import.meta.url), "utf8")) as { java: { version: string } };
let recording: Recording;
if (values.replay) recording = JSON.parse(readFileSync(values.replay, "utf8")) as Recording;
else {
  const seed = integer("seed", values.seed);
  const indices = values.only === undefined ? Array.from({ length: integer("count", values.count) }, (_, i) => i) : [integer("only", values.only)];
  const sequences = indices.map(index => generateSequence(seed, index));
  recording = { version, seed, sequences, java: await record(sequences) };
}
if (values.record) writeFileSync(values.record, JSON.stringify(recording));

const comparing = Date.now();
const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")), { textFormat: "snbt" });
const comparer = new FuzzComparer(parser, recording.version);
const differences: Difference[] = recording.sequences.flatMap((sequence, i) => comparer.compare(sequence, recording.java[i]!));
if (values.out) writeFileSync(values.out, JSON.stringify(differences, null, 1));

const steps = recording.sequences.reduce((sum, sequence) => sum + sequence.steps.length, 0);
console.log(`seed ${recording.seed}、Java ${recording.version}: ${recording.sequences.length} 列・${steps} 手、照合 ${((Date.now() - comparing) / 1000).toFixed(1)} 秒、全体 ${((Date.now() - started) / 1000).toFixed(1)} 秒`);
const succeeded = recording.java.flat().filter(step => scoreValue(step.success) === 1).length;
console.log(`Java で成功した手: ${succeeded}`);
console.log(`差 ${differences.length} 手（${new Set(differences.map(d => d.index)).size} 列）`);
for (const kind of ["silent", "rejects-valid", "accepts-invalid", "unsupported"] as const) {
  const found = differences.filter(d => d.kind === kind);
  console.log(`  ${kind}: ${found.length}`);
  for (const d of values.only === undefined ? found.slice(0, 5) : found) {
    console.log(`    [${d.index}.${d.step}] ${d.command}\n      前: ${d.before}${d.detail ? `\n      中核: ${d.detail}` : ""}`);
    for (const [name, [java, core]] of Object.entries(d.fields)) console.log(`      ${name}: Java ${java} / 中核 ${core}`);
  }
}
