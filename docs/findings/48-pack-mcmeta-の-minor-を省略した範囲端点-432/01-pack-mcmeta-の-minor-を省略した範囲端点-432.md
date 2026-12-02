## pack.mcmeta の minor を省略した範囲端点（#432）

Java 26.3 で `packages/bridge/src/pack-format.servers.test.ts` を実行。合成パックを新規ワールドへ入れ、各関数による storage 書き込みとメタデータ警告を確認した。

- `min_format: [107, 1], max_format: 107` はメタデータのフォールバックなしで読み込まれ、関数が動く。
- `pack_format: 121, min_format: [107, 1], max_format: [999]` も同様。`max_format: [107]` も有効。
- 上限の minor 省略は 0 ではなく全 minor を含む。整数 `107` と `[107]` の両方で、下限 `[107, 2147483647]` まで警告なしで受理された。下限 `108`・上限 `107` の逆転エラーでは上限が `107.*` と表示された。この範囲を読み取る実装では全 Java int minor の上限を `2147483647` で表す。
- 下限 `[121]`・上限 `[121, 0]` は警告なしで関数が動く。下限の minor 省略は 0 として扱える。
- 対照の下限 `[107, 1]`・上限 `[107, 0]` は `Pack min_format (107.1) is greater than max_format (107.0)` の警告が出る。ただし Java は `attempting fallback type` の後にパックを読み込み、関数も動く。したがって関数の実行成功だけでは範囲が有効とは判定できない。テストは逆転した2パックだけが警告を出すことも確認する。

原本のマップは変更せず、実機テストは公開可能な合成パックのみを使う。TypeScript とコーパス用 Python の同じ表による検証は `tools/pack-format.test.ts`。
