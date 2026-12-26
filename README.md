# Silkport

> Move the map. Keep the magic.

Minecraft Java 版の配布ワールドを統合版（Bedrock Edition、BE）向けに変換する CLI です。地形だけでなく、コマンドブロック、データパック、Java 版専用エンティティなどの仕組みごと移植します。地形の変換には Chunker を利用します。

現在は開発中の試験段階であり、動作は保証しません。

## 使い方

配布マップの ZIP を展開せずに渡せます。

```sh
npm run convert:world -- <配布マップ.zip>
```

ZIP の隣に、同じ名前の `.mcworld` と変換レポート（`.mcworld.report.md`・`.mcworld.report.json`）ができます。`.mcworld` を統合版で開くとワールドが取り込まれます。Beta APIs などの実験設定を有効にする必要はありません。展開済みのワールドのディレクトリも渡せます。

最初に一度だけ必要な資材の準備と、出力先の指定などの詳細は [docs/setup.md](docs/setup.md) を参照してください。

## ライセンス

本プロジェクトは [MIT ライセンス](LICENSE)で公開しています。第三者のソフトウェアやデータのライセンスは [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) を参照してください。

開発に使う第三者のワールド（協力者から許諾を受けた作品と、公開ライセンスの作品）と、その変換結果・書き直し・抜粋は、このリポジトリの MIT ライセンスの対象外です。著作権などの権利の扱いは作品ごとに異なります。作品と許諾の範囲は[許諾台帳](docs/world-permissions.md)を参照してください。

## ドキュメント

- [ドキュメント索引](docs/README.md)
- [設計](docs/design.md)
- [開発手順](CLAUDE.md)
