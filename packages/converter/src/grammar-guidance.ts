// 版別文法がないとき、「対応済みだが未導入の版」と「対象外の版」を分けて案内する（#944）。
import { commandGrammarCandidates, textFormatFor, type PackFormatRange } from "@je2be/core";
import { javaGrammarSources, loadJavaGrammars } from "./java-grammars.ts";

/** 案内文の見出し。smoke:corpus は変換 CLI の出力をこれで分類する。 */
export const GRAMMAR_NOT_INSTALLED = "版別文法が未導入です";
export const VERSION_OUT_OF_RANGE = "変換の対象外の版です";

export interface GrammarRequest { dataVersion?: number | undefined; packFormatRange?: PackFormatRange | undefined }

/** 文法が見つからなかったワールド・パックの版について、次に何をすればよいかを返す。 */
export function missingGrammarGuidance({ dataVersion, packFormatRange }: GrammarRequest): string {
  const releases = javaGrammarSources().sort((a, b) => a.dataVersion - b.dataVersion);
  const range = `${releases[0]!.version}〜${releases.at(-1)!.version}`;
  if (dataVersion === undefined && !packFormatRange) return `${VERSION_OUT_OF_RANGE}（DataVersion がなく、版を決められない）。対象は Java ${range} の安定版です`;
  const label = dataVersion !== undefined ? `DataVersion ${dataVersion}` : `pack_format ${[...new Set([packFormatRange!.min[0], packFormatRange!.max[0]])].join("〜")}`;
  const supported = commandGrammarCandidates(releases.map(release => ({ ...release, textFormat: textFormatFor(release.dataVersion) })), {
    ...(dataVersion !== undefined ? { dataVersion } : { packFormatRange: packFormatRange! }),
  });
  if (!supported.length) return `${VERSION_OUT_OF_RANGE}（${label}）。対象は Java ${range} の安定版です（一覧は docs/command-versions.md）`;
  // 形式を共有する版が複数あるときは、selectCommandGrammar と同じく新しい版を使う。
  return `${GRAMMAR_NOT_INSTALLED}（${label}、Java ${supported.map(release => release.version).join("・")}）。Minecraft EULA（https://aka.ms/MinecraftEULA）を読み、同意する場合は npm run setup:converter -- --accept-mojang-eula ${supported.at(-1)!.version} を実行してください`;
}

/** 開発用の集計の開始時に出す警告。すべて導入済みなら undefined。 */
export function uninstalledGrammarWarning(installed: readonly { version: string }[] = loadJavaGrammars()): string | undefined {
  const missing = javaGrammarSources().map(release => release.version).filter(version => !installed.some(grammar => grammar.version === version));
  if (!missing.length) return undefined;
  return `warning: 対応済みの Java 版のうち ${missing.length} 版の文法が未導入です（${missing.join("、")}）。これらの版の入力は「文法なし」になりますが、対象外の版ではありません。npm run setup:grammars -- ${missing.join(" ")} で用意してください`;
}
