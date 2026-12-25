// 変換レポートの Markdown の描画。
import { chainStopNote, type ChainStop } from "../command-chains.ts";
import type { ConvertReport } from "../convert.ts";
import type { PartTarget } from "../tier3-rewrites.ts";
import { classifyReason } from "./reason-rules.ts";
import { describeScope } from "./scope.ts";
import { isJapanese, reportSite, UNDECIDED } from "./text.ts";
import type { ReportContext, ReportWarning, WarningArea, WarningSeverity } from "./types.ts";

const SEVERITY: Record<WarningSeverity, string> = { action: "要対応", caution: "注意", info: "情報" };
export const WARNING_AREAS: Record<WarningArea, string> = {
  command_block: "コマンドブロック", chain: "コマンドブロックのチェーン", datapack: "データパック", entity: "エンティティ", score: "スコア", storage: "storage", sign: "看板", item: "置かれたアイテム", game_rule: "初期ゲームルール",
  world_setting: "初期ワールド設定", forceload: "保存済み forceload", dimension: "ディメンション", world_file: "ワールド同梱ファイル", rewrite: "Tier3 の書き直し",
};

/** Markdown の表のセルに入れる。入力由来の文字列はコードとして出し、表を壊す文字を逃がす。 */
const flat = (text: string): string => text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
const cell = (text: string): string => flat(text).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const code = (text: string): string => { const body = flat(text); return body.includes("`") ? `\`\` ${body} \`\`` : `\`${body}\``; };

const rewriteTargetLabel = (target: PartTarget): string => target.kind === "bedrock" ? `BE 側の実装 ${target.script}（${target.functions.join("、") || "イベントのみ"}）`
  : target.kind === "function" ? `${target.pack} の ${target.functions.join("、")}`
  : target.kind === "chain" ? reportSite(target.dimension, target.head) : `${target.pack} の ${target.paths.join("、")}（無効化）`;

/** 対処の区分。java：作者が Java 側の変更や案内で対処できる。converter：変換器の対応を待つ。none：対処は不要 */
export type RemedyKind = "java" | "converter" | "none";
/** 該当箇所を調べる案内だけの対処。作者が直す内容は決まっていないので、変換器の対応待ちに数える。 */
const LOOKUP_ONLY = /^JSON レポート[^、]*を確認する$/;
export function remedyKind(w: Pick<ReportWarning, "severity" | "remedy">): RemedyKind {
  if (w.severity === "info" || w.remedy === "不要") return "none";
  return w.remedy === UNDECIDED || LOOKUP_ONLY.test(w.remedy) ? "converter" : "java";
}
const REMEDY_KIND: Record<RemedyKind, { label: string; heading: string; note: string }> = {
  java: { label: "Java 側で対処可", heading: "Java 側で対処できる項目", note: "作者が Java 側のワールド・データパックの修正や、プレイヤーへの案内で対処できる項目です。上から順に確認してください。" },
  converter: { label: "変換器の対応待ち", heading: "変換器の対応待ち（対処は未定）", note: "変換器が対応していない項目です。Java 側で直す内容は決まっていません。該当の仕掛けが BE で動かない、または変わり得る箇所の確認に使ってください。" },
  none: { label: "対処不要", heading: "対処が不要な項目（処理の記録）", note: "変換の処理の記録です。" },
};
const SEVERITIES = ["action", "caution", "info"] as const;
const REMEDY_KINDS = ["java", "converter", "none"] as const;

/** 詳細の表に、同じ区分・重大度・分野・コードの警告を出す上限。超えた分は件数だけを出す。 */
export const MARKDOWN_ROWS_PER_CODE = 20;

/** 出現順を保って分ける。 */
function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item); else groups.set(key(item), [item]);
  }
  return groups;
}

/** コード別の表の理由。値で文が変わるコードは、最も多い文と残りの種類数を出す。 */
function summaryMessage(group: readonly ReportWarning[]): string {
  const messages = [...groupBy(group, w => w.message)].sort(([, a], [, b]) => b.length - a.length);
  return messages[0]![0] + (messages.length > 1 ? `（ほか ${messages.length - 1} 種類の理由）` : "");
}

/** 理由の文。日本語の詳細は添える。ランタイムの理由は日本語を含んでも英語の内部の文が前に付く。 */
const explain = (message: string, detail: string | undefined): string =>
  detail && isJapanese(detail) && !detail.startsWith("unsupported runtime command: ") && detail !== message ? `${message}（詳細: ${detail}）` : message;

/** 止める行の表に、チェーン 1 本あたり出す理由の種類の上限 */
export const MARKDOWN_STOP_REASONS = 3;
const stopSite = (stop: ChainStop): string => stop.function ? `関数 ${stop.function} の ${stop.line} 行目` : reportSite(stop.at.dimension, stop.at.pos);

/** 未対応のチェーンのうち、止める行が 2 行以上あるもの（#1385）。1 行だけなら詳細の表の理由がすべて。 */
function renderChainStops(report: ConvertReport): string[] {
  const chains = (report.commands?.chains ?? []).flatMap(({ head, stops }) => stops && stops.total > 1 ? [{ head, stops }] : []);
  if (!chains.length) return [];
  const lines = ["", "## 未対応のチェーンを止める行", ""];
  lines.push(`未対応のチェーンを動かすには、次の行をすべて直す必要があります。${chainStopNote}。各行の場所と理由は JSON レポートの \`commands.chains[].stops\` にあります。`, "");
  lines.push("| チェーンの先頭 | 止める行 | 理由（多い順） |", "| --- | --- | --- |");
  for (const { head, stops } of chains.slice(0, MARKDOWN_ROWS_PER_CODE)) {
    const listed = stops.lines.map(stop => {
      const rule = classifyReason("chain", stop.reason);
      const message = rule?.message ?? "分類していない理由";
      const why = explain(message, stop.reason);
      // 関数名などの値だけが違う理由は 1 種類に数える。個別の規則がない理由は、詳細で分ける。
      return { stop, why, kind: rule && rule.code !== "CHAIN_UNSUPPORTED" ? message : why };
    });
    const reasons = [...groupBy(listed, ({ kind }) => kind).values()].sort((a, b) => b.length - a.length);
    const shown = reasons.slice(0, MARKDOWN_STOP_REASONS).map(same => `${same[0]!.why}：${same.length} 行（${stopSite(same[0]!.stop)}${same.length > 1 ? " など" : ""}）`);
    if (reasons.length > shown.length) shown.push(`ほか ${reasons.length - shown.length} 種類の理由`);
    const total = `${stops.total} 行${stops.total > stops.lines.length ? `（理由の内訳は ${stops.lines.length} 行分）` : ""}`;
    lines.push(`| ${cell(reportSite(head.dimension, head.pos))} | ${total} | ${shown.map(cell).join("<br>")} |`);
  }
  if (chains.length > MARKDOWN_ROWS_PER_CODE) lines.push(`| ほか ${chains.length - MARKDOWN_ROWS_PER_CODE} 本（全件は JSON レポートを参照） | — | — |`);
  return lines;
}

export function renderMarkdownReport(report: ConvertReport, warnings: readonly ReportWarning[], ctx: ReportContext): string {
  const { processed, notChecked } = describeScope(report, ctx);
  const count = (s: WarningSeverity) => warnings.filter(w => w.severity === s).length;
  const lines: string[] = [];
  lines.push("# 変換レポート", "");
  lines.push("Java 版のワールドを統合版（BE）に変換した結果です。変換できなかった箇所と理由を、Java 側の場所で示します。", "");
  lines.push("警告がない箇所も、BE で Java 版と同じように動くことを保証するものではありません。ゲーム内での確認はしていません。", "");
  lines.push("## 概要", "");
  lines.push(`- 入力の版: DataVersion ${ctx.dataVersion ?? "不明"}`);
  lines.push(`- 変換器の版: ${ctx.converterVersion}（地形変換器 Chunker ${ctx.chunkerVersion}、ID の対応表 Java ${ctx.mappingJavaVersion}）`);
  lines.push(`- 要対応: ${count("action")} 件、注意: ${count("caution")} 件、情報: ${count("info")} 件`);
  lines.push("", "### 検査した範囲", "");
  for (const p of processed) lines.push(`- ${p}`);
  lines.push("", "### 検査していない範囲", "");
  for (const n of notChecked) lines.push(`- ${n}`);
  const kinds = (kind: RemedyKind) => warnings.filter(w => remedyKind(w) === kind);
  if (warnings.length) {
    lines.push("", "### 警告コード別の件数", "");
    lines.push(`要対応と注意のうち、Java 側で対処できるものは ${kinds("java").length} 件、変換器の対応待ちは ${kinds("converter").length} 件です。`, "");
    lines.push("| 対処の区分 | 重大度 | コード | 件数 | 理由 |", "| --- | --- | --- | --- | --- |");
    for (const kind of REMEDY_KINDS) for (const severity of SEVERITIES) {
      const byCode = [...groupBy(kinds(kind).filter(w => w.severity === severity), w => w.code)]
        .sort(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b));
      for (const [c, group] of byCode) lines.push(`| ${REMEDY_KIND[kind].label} | ${SEVERITY[severity]} | ${c} | ${group.length} | ${cell(summaryMessage(group))} |`);
    }
  }
  if (report.rewrites?.length) {
    lines.push("", "## Tier3 の書き直し", "");
    lines.push("| ID | 対象 | 採用結果 | 理由 | Java との差 | 検証記録 |", "| --- | --- | --- | --- | --- | --- |");
    for (const { id, target, status, reason, differences, verification } of report.rewrites) {
      const label = !target ? "不明" : (target.kind === "composite" ? target.targets : [target]).map(rewriteTargetLabel).join("／");
      const checked = verification === null ? "—" : JSON.stringify(verification);
      lines.push(`| ${cell(id)} | ${cell(label)} | ${status === "adopted" ? "採用" : "不採用"} | ${cell(reason)} | ${cell(differences.join("、") || "なし")} | ${cell(checked)} |`);
    }
  }
  const triggers = report.scores.triggers ?? [];
  if (triggers.length) {
    lines.push("", "## プレイヤー向けの案内", "", "配布ページなどに次の案内を載せてください。", "");
    lines.push(`> BE 版では、Java 版の \`/trigger <名前> [add|set <値>]\` の代わりに、チャットで \`/je2be:trigger <名前> [add|set <値>]\` と入力します（対象: ${triggers.map(code).join("、")}）。`);
  }
  lines.push(...renderChainStops(report));
  lines.push("", "## 詳細", "");
  if (!warnings.length) lines.push("警告はありません。");
  else lines.push(`同じ分野・重大度・コードの警告が ${MARKDOWN_ROWS_PER_CODE} 件を超える場合は、先頭の ${MARKDOWN_ROWS_PER_CODE} 件だけを示します。全件は JSON レポートの \`warnings\` にあります。`, "");
  for (const kind of REMEDY_KINDS) {
    const ofKind = kinds(kind);
    if (!ofKind.length) continue;
    lines.push(`### ${REMEDY_KIND[kind].heading}（${ofKind.length} 件）`, "", REMEDY_KIND[kind].note, "");
    for (const severity of SEVERITIES) for (const area of Object.keys(WARNING_AREAS) as WarningArea[]) {
      const group = ofKind.filter(w => w.severity === severity && w.area === area);
      if (!group.length) continue;
      lines.push(`#### ${SEVERITY[severity]}: ${WARNING_AREAS[area]}（${group.length} 件）`, "");
      lines.push("| どこが | 何が | なぜ | 対処 | コード |", "| --- | --- | --- | --- | --- |");
      for (const [c, same] of groupBy(group, w => w.code)) {
        for (const w of same.slice(0, MARKDOWN_ROWS_PER_CODE)) {
          lines.push(`| ${cell(w.where)} | ${w.what ? code(w.what) : "—"} | ${cell(explain(w.message, w.detail))} | ${cell(w.remedy)} | ${w.code} |`);
        }
        const omitted = same.length - MARKDOWN_ROWS_PER_CODE;
        if (omitted > 0) lines.push(`| ほか ${omitted} 件（全件は JSON レポートを参照） | — | — | — | ${c} |`);
      }
      lines.push("");
    }
  }
  return lines.join("\n").trimEnd() + "\n";
}
