// 作者が読む変換レポート（design.md 5.11、#351）。
// 変換の JSON（ConvertReport）の reason・issues を安定した警告コードと日本語の文に対応づけ、Markdown にする。
// 作者は Java 側だけを直せる前提で書く（#117）。英語の内部の理由は Markdown にそのまま出さない。
// 実装は convert-report/ にある。ここは公開する型・定数・関数の入口。
export { collectWarnings } from "./convert-report/collect.ts";
export { HAZARD_RULES, TRIGGER_GUIDE } from "./convert-report/fixed-rules.ts";
export { MARKDOWN_ROWS_PER_CODE, remedyKind, renderMarkdownReport, WARNING_AREAS, type RemedyKind } from "./convert-report/markdown.ts";
export { classifyReason } from "./convert-report/reason-rules.ts";
export { reportCodes, type ReportCode } from "./convert-report/report-codes.ts";
export { describeScope } from "./convert-report/scope.ts";
export { isJapanese, reportSite, UNDECIDED } from "./convert-report/text.ts";
export type { ReportContext, ReportWarning, WarningArea, WarningSeverity } from "./convert-report/types.ts";
