# Adoptium API の停止で Converter OS の macOS が落ちる（#1484）

2026-12-24 に、main の `Converter OS` の `convert / macos-latest` が `actions/setup-java@v6`（`distribution: temurin`、`java-version: 25`）で失敗した（[実行 51644639204](https://github.com/tapu18/silkport/actions/runs/51644639204)、[実行 51651137061](https://github.com/tapu18/silkport/actions/runs/51651137061)）。

- `setup-java` は `Trying to resolve the latest version from remote` の直後に HTTP 403 を受けた。本文は「Adoptium API temporarily offline」で、セキュリティ事象の調査のため `api.adoptium.net` を止めたことと、CI などの自動の再試行を控えることを告知していた
- 失敗は変換の手順より前で起きた。変換器のコードは実行されていない
- 実行 51651137061 の `convert / windows-latest` は成功した。`Resolved Java 25.0.5+100000002.0 from tool-cache` と出ており、ランナーに入っている Temurin を使って API から取得していない
- 同じ実行の macOS（arm64）のランナーでは、`setup:converter` が見つけた Java は 17.0.21 だけだった
- macOS の配布元を `microsoft` に変えると、`Java 25.0.5+1 (Microsoft)` を `aka.ms` から取得し、`setup:converter` から変換結果の検査まで成功した（[実行 51655536521](https://github.com/tapu18/silkport/actions/runs/51655536521) の試行 3）。同じ実行の `convert / windows-latest` も成功した
