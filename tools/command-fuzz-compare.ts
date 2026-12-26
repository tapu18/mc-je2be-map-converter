// Java で記録した列を中核のランタイムで流し、1 手ごとに比べる（#1494）。Java も BDS も使わない。
// 差が出たら状態を Java の記録に合わせ直すので、差は「直前の状態と命令 1 つ」の形で 1 件ずつ独立に出る。
import { CommandParser, deserializeCommandIR, executeCommand, functionHostProfile, normalizeCommandIR, parseSnbt, runtimeLineRejection, RuntimeState, serializeCommandIR, toCommandIR, type CommandIR, type NbtCompound, type NbtTag } from "../packages/core/src/index.ts";
import { canonical, OBJECTIVES, resultHolder, successHolder, type FuzzSequence } from "./command-fuzz-generate.ts";

/** 1 手の後の Java。スコアは `scoreboard players get`、storage は `data get storage` の応答そのまま。 */
export interface JavaStep {
  response: string;
  result: string;
  success: string;
  /** 列の保持者ごと。 */
  scores?: string[];
  storage?: string;
}
export type DifferenceKind =
  /** Java は読めずに拒む命令を中核が読む */ | "accepts-invalid"
  /** Java が読む命令を中核が拒む */ | "rejects-valid"
  /** 変換時か実行時に「未対応」と知らせる */ | "unsupported"
  /** 何も知らせずに、成否・結果・状態が違う */ | "silent";
export interface Difference {
  kind: DifferenceKind;
  index: number;
  step: number;
  command: string;
  before: string;
  /** 違った項目ごとの [Java, 中核] */
  fields: Record<string, [java: string, core: string]>;
  detail: string;
  /** その手の Java の応答 */
  response: string;
  /** 同じ列の前の手で、範囲外の番号への `insert` が失敗している（#1648）。関数の列では調べない */
  afterFailedInsert?: boolean;
}

/** `data get` の応答の値。応答の形が違えば例外にして、記録の誤りを差に数えない。 */
export function storageText(response: string): string {
  const text = /^Storage \S+ has the following contents: ([\s\S]*)$/.exec(response)?.[1];
  if (text === undefined) throw new Error(`storage の応答を読めない: ${response}`);
  return text;
}

export function scoreValue(response: string): number | undefined {
  if (response.startsWith("Can't get value of")) return undefined;
  const text = / has (-?\d+) \[/.exec(response)?.[1];
  if (text === undefined) throw new Error(`スコアの応答を読めない: ${response}`);
  return Number(text);
}

/**
 * 比べるための文字列。キーの順は見ない。-0 と 0 も区別しない。Java は -0.0 を 0.0 として持つ（実測）が、
 * 中核に残る符号は、比較・`string`・`data get` のどれからも読めない（マクロの穴からは読める。#1657）。
 * 絵文字の片割れは、RCON の応答では `?` になる（実測）。
 */
export function show(tag: NbtTag): string {
  if (tag.type === "compound") return `{${[...tag.value].sort(([a], [b]) => a < b ? -1 : 1).map(([key, value]) => `${JSON.stringify(key)}:${show(value)}`).join(",")}}`;
  if (tag.type === "list") return `[${tag.value.map(show).join(",")}]`;
  if (tag.type === "string") return JSON.stringify(tag.value.replace(/\p{Surrogate}/gu, "?"));
  if (typeof tag.value === "number") return `${tag.value}:${tag.type}`;
  return tag.type === "long" ? `${tag.value}:long` : `${tag.type}[${[...tag.value as Int32Array].join(",")}]`;
}

export class FuzzComparer {
  private readonly parser: CommandParser;
  private readonly version: string;
  constructor(parser: CommandParser, version: string) {
    this.parser = parser;
    this.version = version;
  }

  /** 変換後のパックと同じく、正規化と直列化を通した命令。 */
  private read(source: string): CommandIR | string {
    try {
      const parsed = this.parser.parse(source);
      if (!parsed.ok) return parsed.error.message;
      const normalized = normalizeCommandIR(toCommandIR(source, parsed.nodes), this.version);
      if (!normalized.ok) return normalized.reason;
      const decoded = deserializeCommandIR(serializeCommandIR({ grammarVersion: this.version, textFormat: this.parser.options.textFormat, ir: normalized.ir }));
      return decoded.ok ? decoded.document.ir : decoded.diagnostic;
    } catch (error) { return `例外: ${String(error)}`; }
  }

  compare(sequence: FuzzSequence, java: readonly JavaStep[]): Difference[] {
    const { index, storage, holders } = sequence, differences: Difference[] = [];
    const state = new RuntimeState();
    let afterFailedInsert = false;
    for (const objective of OBJECTIVES) state.scores.addObjective(objective, "dummy");
    const snapshot = () => holders.length
      ? holders.map(holder => `${holder}=${state.scores.get(holder, "f") ?? "なし"}`).join(" ")
      : show(canonical(state.storage.get(storage)));
    for (const [step, { command, wrapped }] of sequence.steps.entries()) {
      const recorded = java[step]!, before = snapshot(), failedBefore = afterFailedInsert;
      afterFailedInsert ||= recorded.response.startsWith("Invalid list index");
      const invalid = recorded.response.includes("<--[HERE]");
      const ir = this.read(wrapped);
      const fields: Difference["fields"] = {};
      let kind: DifferenceKind = "silent", detail = "";
      if (typeof ir === "string") {
        if (!invalid) { kind = "rejects-valid"; detail = ir; fields.parse = ["読める", ir]; }
      } else if (invalid) {
        kind = "accepts-invalid"; detail = recorded.response; fields.parse = [recorded.response, "読める"];
      } else {
        const rejection = runtimeLineRejection(ir, functionHostProfile);
        const outcome = executeCommand(state, ir);
        const error = rejection?.error ?? ("error" in outcome ? outcome.error : undefined);
        if (error?.startsWith("unsupported")) kind = "unsupported";
        detail = error ?? "";
        const check = (name: string, expected: string, actual: string) => { if (expected !== actual) fields[name] = [expected, actual]; };
        check("result", String(scoreValue(recorded.result)), String(state.scores.get(resultHolder(index, step), "r")));
        check("success", String(scoreValue(recorded.success)), String(state.scores.get(successHolder(index, step), "r")));
        if (recorded.storage !== undefined) check("storage", show(canonical(parseSnbt(storageText(recorded.storage)))), snapshot());
        for (const [i, holder] of holders.entries()) check(holder, String(scoreValue(recorded.scores![i]!)), String(state.scores.get(holder, "f")));
      }
      if (!Object.keys(fields).length) continue;
      differences.push({ kind, index, step, command, before, fields, detail, response: recorded.response, afterFailedInsert: failedBefore });
      this.resync(state, sequence, recorded);
    }
    return differences;
  }

  private resync(state: RuntimeState, { storage, holders }: FuzzSequence, java: JavaStep): void {
    if (java.storage !== undefined) state.storage.values.set(storage, restore(parseSnbt(storageText(java.storage))) as NbtCompound);
    for (const [i, holder] of holders.entries()) {
      const value = scoreValue(java.scores![i]!);
      if (value === undefined) state.scores.reset(holder, "f"); else state.scores.set(holder, "f", value);
    }
  }
}

/** 応答の非有限の数だけを戻す。混ざったリストは中核の持ち方（包んだ形）のまま残す。 */
export function restore(tag: NbtTag): NbtTag {
  if (tag.type === "compound") return { type: "compound", value: new Map([...tag.value].map(([key, value]) => [key, restore(value)])) };
  if (tag.type === "list") return { ...tag, value: tag.value.map(restore) };
  return canonical(tag);
}
