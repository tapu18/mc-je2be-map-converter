// 対象ワールドの版に合う文法とブロックの既定状態を選ぶ規則を、変換の各経路（コマンドブロック・データパック・CLI）で共有する（#843）。
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { selectCommandGrammar, textFormatFor, type CommandGrammar } from "@je2be/core";
import { fixedJavaDataVersion, fixedJavaVersion, loadJavaGrammars, type JavaGrammarInstallation, type JavaGrammarSource } from "./java-grammars.ts";

/** 利用者が明示した資材（--commands / --blocks）。ワールドの版による自動選択より優先する。 */
export interface GrammarOverrides { commandsJson?: string; blocksJson?: string }

/** 文法の版の情報。commandsPath は生成済みの文法があるときだけ持つ。 */
export type GrammarVersion = Pick<CommandGrammar, "version" | "dataVersion" | "textFormat"> & {
  source: Pick<JavaGrammarSource, "functionDirectory">;
  commandsPath?: string;
};

/**
 * 明示された commands.json を読むときの版。commands.json は版を持たないので、次の順に決める。
 * 1. ワールドの DataVersion と同じ版（生成済みの文法か固定版）
 * 2. 内容のハッシュが一致する生成済みの文法の版
 * 3. ワールドの DataVersion がなければ固定版
 * DataVersion はあるがどれにも当たらない場合は、版を推測せず undefined を返す。
 */
export function overriddenGrammarVersion(grammars: readonly JavaGrammarInstallation[], dataVersion: number | undefined, commandsJson: string): GrammarVersion | undefined {
  const installed = selectCommandGrammar(grammars, dataVersion === undefined ? {} : { dataVersion });
  if (installed.ok) return installed.grammar;
  const fixed = (): GrammarVersion => ({ version: fixedJavaVersion, dataVersion: fixedJavaDataVersion, textFormat: textFormatFor(fixedJavaDataVersion), source: { functionDirectory: "function" } });
  if (dataVersion === fixedJavaDataVersion) return fixed();
  const sha256 = createHash("sha256").update(readFileSync(commandsJson)).digest("hex");
  const [same] = grammars.filter(g => g.commandsSha256 === sha256).sort((a, b) => b.dataVersion - a.dataVersion);
  if (same) return dataVersion === undefined ? same : { ...same, textFormat: textFormatFor(dataVersion) };
  return dataVersion === undefined ? fixed() : undefined;
}

/** 文法の版の blocks.json。明示指定、固定版のレポート、生成済みの文法と同じ場所の順に選ぶ。 */
export function blocksJsonFor(grammar: Pick<GrammarVersion, "dataVersion" | "commandsPath">, fixedBlocksJson: string, overrides?: GrammarOverrides): string {
  if (overrides?.blocksJson) return overrides.blocksJson;
  return grammar.dataVersion === fixedJavaDataVersion || !grammar.commandsPath ? fixedBlocksJson : join(dirname(grammar.commandsPath), "blocks.json");
}

/**
 * extract が --blocks なしで使う blocks.json。対象版のものが手元になければ固定版で代用し、exact を false にする。
 * servers は setup:converter の出力先。
 */
export function installedBlocksJson(dataVersion: number | undefined, servers: string): { path: string; exact: boolean } | undefined {
  if (dataVersion !== undefined && dataVersion !== fixedJavaDataVersion) {
    const selected = selectCommandGrammar(loadJavaGrammars(join(servers, "grammars")), { dataVersion });
    const path = selected.ok ? join(dirname(selected.grammar.commandsPath), "blocks.json") : undefined;
    if (path && existsSync(path)) return { path, exact: true };
  }
  if (!existsSync(servers)) return undefined;
  const reports = readdirSync(servers).filter(name => name.startsWith("reports-")).sort().pop();
  const path = reports && join(servers, reports, "reports", "blocks.json");
  return path && existsSync(path) ? { path, exact: dataVersion === fixedJavaDataVersion } : undefined;
}
