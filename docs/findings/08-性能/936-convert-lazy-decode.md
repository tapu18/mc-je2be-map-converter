# 変換時に必要な関数行だけを復元する（#936）

2026-12-20、開発機（WSL2、Node）で配布マップの 19 ワールドを `convertWorld` に通した。地形変換は含まない（Chunker の起動を、`level.dat` だけを置くスクリプトに置き換えた）。旧版の文法も用意した状態で測った。時間は変更前後で各 1 回で、揺れは測っていない。

## 出力は変わらない

19 ワールドすべてで、出力の全ファイルと変換レポートを合わせたハッシュが変更前と一致した。比較には、表示モデルの警告（12 ワールド）、`command_block_write` の警告（3 ワールド）、`execute on target|attacker` の診断（1 ワールド、7 件）が含まれる。

## 最大の作品の時間

| 項目 | 変更前 | 変更後 |
| --- | --- | --- |
| `convertWorld` 全体（地形変換を除く） | 29.0 秒 | 18.6 秒 |
| プロセスの最大メモリ | 1,906 MB | 1,773 MB |

変更後の CPU プロファイル（別の 1 回、包括時間）では、`collectDisplayModels` は 429 ms、`clickRelationDiagnostics` は 550 ms、`deserializeCommandIR` は合計 276 ms だった。変更前の `collectDisplayModels` と `decodeAll` は各約 4.9 秒（[#784 の実測](784-convert-redecode.md)）。

## `decodeAll` をなくした理由

- 検証としては重複していた。変換器が作る行は、`serializeCommandIR` が書き出すときに同じ検査を通っている。
- 復元した IR は後段の 2 つの判定が全行を読むのに使っていたが、どちらも必要な行は一部だけだった。`decodeAll` を外すだけでは、`functionExecutors` が同じ行を復元し直して約 4.7 秒かかった。
- そこで `FunctionTable.search` が復元前の文字列を先に調べ、必要な語がない行を飛ばす。`collectDatapacks` の IR を使い回す案は、全行の IR を変換の終わりまで保持することになるため採らなかった。

根拠のテスト：`function-table.test.ts`、`display-pack.test.ts`、`chain-hazards.test.ts`、`click-relations.data.test.ts`。
