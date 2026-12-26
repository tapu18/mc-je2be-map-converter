// Java で記録した関数の列を中核のランタイムで流し、1 手ごとに比べる（#1598）。Java も BDS も使わない。
// 関数とタグは製品の変換器で読むので、読み込まれない関数・タグの扱いも比べる。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { settleFunctionTags } from "../packages/converter/src/datapack-checks.ts";
import { newCollection, type CollectedPack, type PackReader } from "../packages/converter/src/datapack-collection.ts";
import { compileFunction } from "../packages/converter/src/datapack-functions.ts";
import {
  advanceScheduledTick, CommandParser, deserializeCommandIR, executeCommand, loadDatapacks, normalizeCommandIR, parseSnbt, RuntimeState, serializeCommandIR, toCommandIR,
  type CommandIR, type Datapacks, type ExecutionHost, type NbtCompound, type NbtTag,
} from "../packages/core/src/index.ts";
import { restore, scoreValue, show, storageText, type Difference, type JavaStep } from "./command-fuzz-compare.ts";
import { INIT, RESET, type FuzzProgram } from "./command-fuzz-functions-generate.ts";
import { canonical, OBJECTIVES, resultHolder, successHolder } from "./command-fuzz-generate.ts";

export const PACK = "fuzz-functions";
/** 1 つの命令の後の Java。schedule の列だけ、1 tick 進めた後の状態と、命令を流したときのゲーム時間を持つ。 */
export interface JavaCall extends JavaStep { ticked?: JavaStep; gametime?: number }

/** 結果と成否をスコアに取る形。Java にも中核にもこれを流す。 */
export function wrapCall(command: string, index: number, step: number): string {
  const stores = `execute store result score ${resultHolder(index, step)} r store success score ${successHolder(index, step)} r`;
  return command.startsWith("execute ") ? `${stores} ${command.slice("execute ".length)}` : `${stores} run ${command}`;
}

const functionText = (lines: readonly string[]): string => `${lines.join("\n")}\n`;

/** 全部の列の関数とタグを 1 つのデータパックに書く。 */
export function writePrograms(directory: string, programs: readonly FuzzProgram[], packFormat: number): void {
  const write = (path: string, text: string) => {
    const file = join(directory, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  write("pack.mcmeta", JSON.stringify({ pack: { description: PACK, min_format: packFormat, max_format: packFormat } }));
  for (const { ns, functions, tags } of programs) {
    for (const [name, lines] of Object.entries(functions)) write(`data/${ns}/function/${name}.mcfunction`, functionText(lines));
    for (const [name, values] of Object.entries(tags)) write(`data/${ns}/tags/function/${name}.json`, JSON.stringify({ values }));
  }
}

export const serverVersion = (JSON.parse(readFileSync(new URL("./servers.json", import.meta.url), "utf8")) as { java: { version: string; dataVersion: number; packFormat: number } }).java;

/** 製品の変換器で列の関数とタグを読む。Java が読み込まない関数は入らない。`reported` は、変換レポートに出る理由を関数ごとに持つ。 */
function convert({ ns, functions, tags }: FuzzProgram, parser: CommandParser): { data: Datapacks; reported: Map<string, string> } {
  const collection = newCollection();
  const pack: CollectedPack = { name: PACK, grammar: serverVersion.version, functions: {}, tags: {} };
  const { version, dataVersion } = serverVersion;
  const reader: PackReader = {
    name: PACK, pack, parser, collection, grammar: { version, dataVersion, textFormat: "snbt", source: { functionDirectory: "function" } },
    entityTypeTags: {}, blockTags: {}, rewrite: undefined, nativeContext: undefined, nativeLines: [], templates: undefined, templateDirectory: "structure",
  };
  for (const [name, lines] of Object.entries(functions)) compileFunction(reader, `data/${ns}/function/${name}.mcfunction`, `${ns}:${name}`, Buffer.from(functionText(lines)));
  for (const [name, values] of Object.entries(tags)) pack.tags[`${ns}:${name}`] = { values };
  collection.packs.push(pack);
  settleFunctionTags(collection);
  const reported = new Map(collection.diagnostics.flatMap(({ path, reason, error }): [string, string][] => {
    const name = /function\/(\w+)\.mcfunction/.exec(path)?.[1];
    return name && pack.functions[`${ns}:${name}`] ? [[`${ns}:${name}`, error ?? reason]] : [];
  }));
  return { data: { schemaVersion: 1, packs: [pack] }, reported };
}

/** storage の一番上のキーごとの値。 */
const keys = (tag: NbtTag): Map<string, string> => new Map(tag.type === "compound" ? [...tag.value].map(([key, value]) => [key, show(canonical(value))]) : []);

export class FunctionComparer {
  private readonly parser: CommandParser;
  constructor(parser: CommandParser) { this.parser = parser; }

  private read(source: string): CommandIR | string {
    const parsed = this.parser.parse(source);
    if (!parsed.ok) return parsed.error.message;
    const normalized = normalizeCommandIR(toCommandIR(source, parsed.nodes), serverVersion.version);
    if (!normalized.ok) return normalized.reason;
    const decoded = deserializeCommandIR(serializeCommandIR({ grammarVersion: serverVersion.version, textFormat: "snbt", ir: normalized.ir }));
    return decoded.ok ? decoded.document.ir : decoded.diagnostic;
  }

  compare(program: FuzzProgram, java: readonly JavaCall[]): Difference[] {
    const { index, ns, holders } = program, storage = `${ns}:s`, differences: Difference[] = [];
    const { data, reported } = convert(program, this.parser);
    let reports: string[] = [], warned = false;
    const host: Partial<ExecutionHost> = {
      unsupportedLine: (error, source, origin) => { reports.push(`${origin.function}:${origin.line} ${error}（${source}）`); },
      // 変換レポートで知らせた関数は、その行に届かなくても黙った差に数えない（Java は動く前に関数ごと止める）
      functionStarted: id => { if (reported.has(id)) { warned = true; reports.push(`${id} 変換時の警告: ${reported.get(id)}`); } },
      functionFailure: (id, line, error, source) => { reports.push(`${id}:${line} ${error}${source ? `（${source}）` : ""}`); },
    };
    const state = new RuntimeState(host as ExecutionHost);
    for (const objective of OBJECTIVES) state.scores.addObjective(objective, "dummy");
    loadDatapacks(state, data);
    const run = (name: string) => {
      const result = executeCommand(state, this.read(`function ${ns}:${name}`) as CommandIR);
      if (!result.success && result.error !== "no result") throw new Error(`${ns}:${name} が動かない: ${result.error}`);
    };
    const snapshot = () => `${holders.map(holder => `${holder}=${state.scores.get(holder, "f") ?? "なし"}`).join(" ")} ${show(canonical(state.storage.get(storage)))}`;
    run(INIT);
    for (const [step, command] of program.commands.entries()) {
      const recorded = java[step]!;
      run(RESET);
      const before = snapshot(), fields: Difference["fields"] = {};
      reports = [];
      warned = false;
      let detail = "", kind: Difference["kind"] = "silent";
      const check = (name: string, expected: string, actual: string) => { if (expected !== actual) fields[name] = [expected, actual]; };
      const checkState = (prefix: string, { storage: text, scores }: JavaStep) => {
        const expected = keys(parseSnbt(storageText(text!))), actual = keys(state.storage.get(storage));
        for (const key of new Set([...expected.keys(), ...actual.keys()])) check(prefix + key, expected.get(key) ?? "なし", actual.get(key) ?? "なし");
        for (const [i, holder] of holders.entries()) check(prefix + holder, String(scoreValue(scores![i]!)), String(state.scores.get(holder, "f")));
      };
      if (recorded.gametime !== undefined && step === 0) state.schedule.restore({ tick: recorded.gametime, entries: [] });
      // 読めずに断られたのは命令そのものだけを数える。呼んだマクロの置き換えの失敗にも同じ印が付く
      const ir = this.read(wrapCall(command, index, step)), invalid = recorded.response.includes("<--[HERE]") && !recorded.response.includes("Failed to instantiate function");
      if (typeof ir === "string" || invalid) {
        if (typeof ir === "string" && invalid) continue;
        kind = invalid ? "accepts-invalid" : "rejects-valid";
        detail = invalid ? recorded.response : ir as string;
        fields.parse = invalid ? [recorded.response, "読める"] : ["読める", detail];
      } else {
        const outcome = executeCommand(state, ir);
        if (!outcome.success && "error" in outcome && outcome.error) reports.push(outcome.error);
        check("result", String(scoreValue(recorded.result)), String(state.scores.get(resultHolder(index, step), "r")));
        check("success", String(scoreValue(recorded.success)), String(state.scores.get(successHolder(index, step), "r")));
        checkState("", recorded);
        if (recorded.ticked && !Object.keys(fields).length) {
          for (const { result } of advanceScheduledTick(state)) if (!result.success && "error" in result && result.error) reports.push(result.error);
          checkState("1 tick 後の ", recorded.ticked);
        }
        detail = [...new Set(reports)].join("\n");
        if (warned || /unsupported|macro value (?:matches|can be|changes)/.test(detail)) kind = "unsupported";
      }
      if (!Object.keys(fields).length) continue;
      differences.push({ kind, index, step, command, before, fields, detail, response: recorded.response });
      // 予約の中身は Java から読めないので、schedule の列は最初の差で止める
      if (recorded.ticked) break;
      this.resync(state, program, recorded);
    }
    return differences;
  }

  private resync(state: RuntimeState, { ns, holders }: FuzzProgram, java: JavaStep): void {
    state.storage.values.set(`${ns}:s`, restore(parseSnbt(storageText(java.storage!))) as NbtCompound);
    for (const [i, holder] of holders.entries()) {
      const value = scoreValue(java.scores![i]!);
      if (value === undefined) state.scores.reset(holder, "f"); else state.scores.set(holder, "f", value);
    }
  }
}
