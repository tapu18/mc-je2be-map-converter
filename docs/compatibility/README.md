# 要素ごとの非対応と既知の誤差

Java 版のコマンドや要素のうち、**何が動かないか・Java とどう違うか**を細かく調べるためのページ。全体の見通しと対応の予定は[対応状況の概要](../feature-status.md)を先に見る。

<!-- generated:versions -->

対象の版：Java 26.3 / BDS 1.26.71.1（`tools/servers.json`）、ID の対応表は Geyser `03224e6`。

<!-- /generated -->

| 調べたいこと | ページ |
| --- | --- |
| コマンドの形（引数の組み合わせ）、`execute` の修飾句、セレクタ、ゲームルール | [コマンド](commands.md) |
| 進捗、`predicate`、マクロ、移さない定義 | [データパック](datapacks.md) |
| エンティティの種類、召喚時の NBT、`data` で読み書きできる NBT、代替エンティティの近似 | [エンティティと NBT](entities.md) |
| アイテムのコンポーネント、テキスト、クリック、音・粒子・効果の ID | [アイテム・テキスト・ID](items-and-text.md) |
| 変換レポートに出た警告コードの意味 | [警告コード](warnings.md) |

## 読み方

| 記号 | 意味 |
| --- | --- |
| ○ | 変換器とランタイムが受け付ける |
| △ | 値によって受け付けない、または近似になる |
| × | 受け付けない。データパックの関数とランタイムで動くチェーンでは、その行が失敗する |

- **○ は「Java と同じ結果になる」という意味ではない。** 固定版の文法の形に代表的な値を入れ、製品と同じ判定に通した結果で、BE では実行していない。実行結果の差は各ページの「既知の誤差」に書く。
- **形の書き方**：`<名前>` は引数、`(a|b)` はどちらか、`…` は省略できる後続も含むすべての形。
- **既知の誤差**は、Java の記録と BDS の結果を比べた実測に基づき、根拠へリンクする。確かめていないことは「未確認」と書く。見た目と操作感は、ほとんどが未確認。
- 対象は Java 26.3 の書き方。旧版のワールドの書き方は[版別文法](../command-versions.md)に従って新しい形に直してから同じ判定に通す。
- ワールドの保存データ（チーム・ボスバー・ワールドボーダーなど）の扱いは[対応状況の概要の「ワールド」](../feature-status.md#1-ワールド)にある。
- 項目ごとの方式と根拠、配布マップでの使用頻度は[互換性台帳](../compatibility-ledger.md)にある。

## 再生成

`<!-- generated:… -->` と `<!-- /generated -->` に挟まれた部分は、コードと Java の生成レポートから作る。手で直さない。

```sh
npm run setup:servers    # 初回だけ
npm run setup:mappings   # 初回だけ
npm run docs:compatibility            # 生成部分を書き換える
npm run docs:compatibility -- --check # 古ければ失敗する
```

- **いつ**：対応する形・値・警告コードを変えた PR と、Java・BE・対応表の版を上げた PR で実行し、差分を同じ PR に入れる。古いままだと `npm run check` の `tools/compatibility-details.data.test.ts` が失敗する。
- **手で直すもの**：生成部分の外の文章。対応や誤差が変わったら、同じ PR で直す。
- **表の中の日本語の制限**は `tools/compatibility-detail-blocks.ts` にある。対応するトリガー・`predicate` の条件と項目・コンポーネントが増えると、説明を書くまで生成か型チェックが失敗する。
- 表の判定は `tools/runtime-coverage.ts`、コマンドの形は `tools/compatibility-forms.ts`、警告コードは `packages/converter/src/convert-report.ts` の `reportCodes` から作る。
