// 関数の制御フロー・マクロ・schedule の小さなパックを機械で作り、Java と中核のランタイムの差を探す（#1598、docs/command-fuzz.md）。
//   npm run fuzz:functions -- [--seed 1] [--count 1000] [--only <列の番号>] [--programs <手で書いた列.json>] [--record <記録.json>] [--replay <記録.json>] [--out <差.json>]
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { JavaServer, paths } from "../packages/bridge/src/index.ts";
import { javaTicks } from "../packages/bridge/src/scenario/run-java.ts";
import { acquireServerTestLock } from "../packages/bridge/src/server-test-lock.ts";
import { CommandParser } from "../packages/core/src/index.ts";
import { scoreValue, type JavaStep } from "./command-fuzz-compare.ts";
import { FunctionComparer, PACK, serverVersion, wrapCall, writePrograms, type JavaCall } from "./command-fuzz-functions-compare.ts";
import { generateProgram, INIT, RESET, type FuzzProgram } from "./command-fuzz-functions-generate.ts";
import { OBJECTIVES, resultHolder, successHolder } from "./command-fuzz-generate.ts";

interface Recording { version: string; seed: number; programs: FuzzProgram[]; java: JavaCall[][] }

async function record(programs: readonly FuzzProgram[]): Promise<JavaCall[][]> {
  const release = await acquireServerTestLock();
  const work = mkdtempSync(join(tmpdir(), "je2be-fuzz-"));
  try {
    writePrograms(join(work, PACK), programs, serverVersion.packFormat);
    const java = await JavaServer.start({ forceload: [0, 0, 0, 0], datapacks: [join(work, PACK)] });
    try {
      const started = Date.now();
      await java.exec("tick freeze");
      for (const objective of OBJECTIVES) await java.exec(`scoreboard objectives add ${objective} dummy`);
      const score = (holder: string, objective: string) => java.exec(`scoreboard players get ${holder} ${objective}`);
      const observe = async ({ index, ns, holders }: FuzzProgram, step: number, response: string): Promise<JavaStep> => {
        const scores: string[] = [];
        for (const holder of holders) scores.push(await score(holder, "f"));
        return { response, result: await score(resultHolder(index, step), "r"), success: await score(successHolder(index, step), "r"), scores, storage: await java.exec(`data get storage ${ns}:s`) };
      };
      const call = async (program: FuzzProgram, step: number): Promise<JavaCall> => {
        await java.exec(`function ${program.ns}:${RESET}`);
        return observe(program, step, await java.exec(wrapCall(program.commands[step]!, program.index, step)));
      };
      const recorded = new Map<FuzzProgram, JavaCall[]>();
      for (const program of programs) {
        await java.exec(`function ${program.ns}:${INIT}`);
        const steps: JavaCall[] = [];
        recorded.set(program, steps);
        if (program.kind !== "schedule") for (const step of program.commands.keys()) steps.push(await call(program, step));
      }
      // 時刻は全部の列に共通なので、schedule の列は 1 手ずつそろえて進める
      const scheduled = programs.filter(program => program.kind === "schedule");
      for (let step = 0; step < Math.max(0, ...scheduled.map(program => program.commands.length)); step++) {
        const gametime = Number(/(\d+)/.exec(await java.exec("time query gametime"))![1]);
        for (const program of scheduled) recorded.get(program)!.push({ ...await call(program, step), gametime });
        await javaTicks(java, 1);
        for (const program of scheduled) recorded.get(program)![step]!.ticked = await observe(program, step, "");
      }
      console.log(`Java での実行: ${programs.length} 列、${((Date.now() - started) / 1000).toFixed(1)} 秒`);
      return programs.map(program => recorded.get(program)!);
    } finally { await java.stop(); }
  } finally { rmSync(work, { recursive: true, force: true }); release(); }
}

const { values } = parseArgs({ options: {
  seed: { type: "string", default: "1" }, count: { type: "string", default: "1000" }, only: { type: "string" }, programs: { type: "string" },
  record: { type: "string" }, replay: { type: "string" }, out: { type: "string" },
} });
const integer = (name: string, text: string): number => {
  if (!/^\d+$/.test(text)) throw new Error(`--${name} は 0 以上の整数: ${text}`);
  return Number(text);
};

const started = Date.now();
let recording: Recording;
if (values.replay) recording = JSON.parse(readFileSync(values.replay, "utf8")) as Recording;
else {
  const seed = integer("seed", values.seed);
  const indices = values.only === undefined ? Array.from({ length: integer("count", values.count) }, (_, i) => i) : [integer("only", values.only)];
  const programs = values.programs === undefined ? indices.map(index => generateProgram(seed, index)) : JSON.parse(readFileSync(values.programs, "utf8")) as FuzzProgram[];
  recording = { version: serverVersion.version, seed, programs, java: await record(programs) };
}
if (values.record) writeFileSync(values.record, JSON.stringify(recording));

const comparing = Date.now();
const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")), { textFormat: "snbt" });
const { programs, java } = recording;
const comparer = new FunctionComparer(parser);
const differences = programs.flatMap((program, i) => comparer.compare(program, java[i]!));
if (values.out) writeFileSync(values.out, JSON.stringify(differences, null, 1));

const calls = java.flat();
console.log(`seed ${recording.seed}、Java ${recording.version}: ${programs.length} 列・${calls.length} 手、照合 ${((Date.now() - comparing) / 1000).toFixed(1)} 秒、全体 ${((Date.now() - started) / 1000).toFixed(1)} 秒`);
console.log(`Java で成功した手: ${calls.filter(call => scoreValue(call.success) === 1).length}、関数が 1 つ以上動いた手: ${calls.filter(call => !/log: \[\]/.test(call.storage!)).length}`);
console.log(`差 ${differences.length} 手（${new Set(differences.map(d => d.index)).size} 列）`);
for (const kind of ["silent", "rejects-valid", "accepts-invalid", "unsupported"] as const) {
  const found = differences.filter(d => d.kind === kind);
  console.log(`  ${kind}: ${found.length}`);
  for (const d of values.only === undefined ? found.slice(0, 5) : found) {
    console.log(`    [${d.index}.${d.step}] ${d.command}\n      前: ${d.before}${d.detail ? `\n      中核: ${d.detail.replaceAll("\n", "\n        ")}` : ""}`);
    for (const [name, [expected, actual]] of Object.entries(d.fields)) console.log(`      ${name}:\n        Java ${expected}\n        中核 ${actual}`);
  }
}
if (values.only !== undefined) for (const { functions, tags } of programs) {
  for (const [name, lines] of Object.entries(functions)) console.log(`--- ${name}\n${lines.join("\n")}`);
  console.log(`--- タグ ${JSON.stringify(tags)}`);
}
