// 検査した範囲と検査していない範囲の記述。
import type { ConvertReport } from "../convert.ts";
import { FUNCTION_DIRECTORY } from "./text.ts";
import type { ReportContext } from "./types.ts";

/** 実際に行った処理と、その結果から言える検査しなかった範囲。固定文にせず、変換結果から作る。 */
export function describeScope(report: ConvertReport, ctx: ReportContext): { processed: string[]; notChecked: string[] } {
  const processed: string[] = [];
  const notChecked: string[] = [];
  const c = report.commands;
  if (c) {
    const total = c.counts.rewritten + c.counts.unchanged + c.counts.unsupported + c.counts.invalid;
    const by = (s: string) => c.chains.filter(chain => chain.status === s).length;
    processed.push(`コマンドブロックのコマンド ${total} 個を確認した（BE の書き方に書き換え ${c.counts.rewritten}、そのまま ${c.counts.unchanged}、BE コマンド 1 個にできない ${c.counts.unsupported}、Java として読めない ${c.counts.invalid}）`);
    processed.push(`コマンドブロックのチェーン ${c.chains.length} 本を振り分けた（BE コマンドで実行 ${by("native")}、ランタイムで実行 ${by("runtime")}、未対応 ${by("unsupported")}）`);
    if (by("runtime")) notChecked.push("ランタイムで実行するチェーンの BE 上の動作");
  } else {
    notChecked.push("コマンドブロックのコマンド（書き換えを行っていない）");
  }
  processed.push(report.datapacks.functions || report.datapacks.diagnostics.length
    ? `データパックの関数 ${report.datapacks.functions} 個をランタイムパックに同梱した`
    : "有効なデータパックの関数はなかった");
  const omitted = report.datapacks.omitted.filter(dir => !FUNCTION_DIRECTORY.test(dir));
  if (omitted.length) notChecked.push(`データパックの関数・関数タグ以外の内容（${omitted.join("、")}）`);
  processed.push(`エンティティ ${report.entities.scheduled} 体を BE の初回読み込み時に再配置する（省いたもの ${report.entities.skipped.length} 体）`);
  if (report.entities.scheduled) notChecked.push("エンティティの再配置の成否（失敗はワールドのコンテンツログに出る）");
  if (report.entities.chunker) {
    processed.push(`額縁・光る額縁・絵画の計 ${report.entities.chunker} 体を地形変換器 Chunker に渡した`);
    if (report.entities.frames) processed.push(`そのうち額縁 ${report.entities.frames} 個に、セレクタ・データの読み取り用のエンティティを初回読み込み時に付ける`);
    const frames = report.entities.frameItems;
    if (frames) processed.push(`額縁 ${frames.containers} 個の中身のアイテムのデータを調べた（失われる・変わる・未確認の指摘 ${frames.issues.length} 件）`);
    notChecked.push("Chunker に渡した額縁・絵画の位置・向き・絵柄など、個々の変換結果");
  }
  if (report.savedForceload?.scheduled) {
    processed.push(`保存済み forceload の ${report.savedForceload.scheduled} チャンクを ${report.savedForceload.areas} 領域として初期化パックに入れた`);
    notChecked.push("保存済み forceload 領域の起動時の作成結果（失敗はワールドのコンテンツログに出る）");
  }
  processed.push(`スコアの目的 ${report.scores.objectives} 個・値 ${report.scores.participants} 件と storage ${report.storage.entries} 件を初期化パックに入れた`);
  processed.push("出力ワールドでコマンドとコマンドブロックを有効にした。生成したパックは安定版の Script API だけを使うため Beta APIs などの実験設定は不要で、変更していない");
  if (report.gameRules) {
    processed.push(`Java の保存済みゲームルールを読み、${report.gameRules.applied} 件を BE の level.dat に反映した`);
    for (const { name, value, reason } of report.gameRules.covered) processed.push(`ゲームルール ${name} = ${value}：BE に対応する設定はないが、同じ動作になる（${reason}）`);
  }
  const triggers = report.scores.triggers ?? [];
  if (triggers.length) processed.push(`trigger の目的変数 ${triggers.length} 個（${triggers.join("、")}）を、BE ではプレイヤーが /je2be:trigger で入力できるようにした`);
  notChecked.push(c
    ? "関数どうしの状態の依存と、ブロック・エンティティを介したチェーンどうしの依存（チェーンどうしはスコア・タグ・storage だけを調べた）"
    : "チェーンどうし・関数どうしの状態の依存（実行順の前後関係）");
  if (c?.signs?.length) processed.push(`クリック命令のある看板 ${c.signs.length} 個を確認した（BE で登録 ${c.signs.filter(s => s.status === "registered").length}）`);
  const items = report.placedItems;
  if (items?.items) processed.push(`容器・書見台 ${items.containers} 個に置かれたアイテム ${items.items} 個のデータを調べた（失われる・変わる・未確認の指摘 ${items.issues.length} 件）`);
  notChecked.push(items
    ? "ストラクチャーなど、コマンドブロック・看板・置かれた本以外に書かれたコマンドやテキスト"
    : "本・ストラクチャーなど、コマンドブロックと看板以外に書かれたコマンドやテキスト");
  notChecked.push("入力の Java リソースパックのうち、item_display が見せるアイテムのモデル以外（移植していない）");
  notChecked.push("ブロック・アイテムなど地形の変換結果（地形変換器 Chunker に任せている）");
  if (ctx.dataVersion !== ctx.mappingDataVersion) notChecked.push(`Java ${ctx.mappingJavaVersion} と異なる版のブロック・アイテムの差（ID の対応表は Java ${ctx.mappingJavaVersion} のもの）`);
  return { processed, notChecked };
}
