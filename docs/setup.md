# 変換だけに必要な準備（#731）

Java 版のワールドを変換するだけなら、開発・検証用の `setup:servers`（BDS・Fabric・Carpet を含み、Linux x64 専用）は要らない。
`setup:converter` が、変換に使う資材だけを `servers/` に用意する。

## 必要なもの

- Node.js 24 以上
- Java 25 以上（Chunker と Java 版のデータ生成に使う）。Linux x64 でなければ [Temurin](https://adoptium.net/temurin/releases/?version=25) などから入れる。Linux x64 では、見つからないとき固定版の JRE を `servers/jre` に取得する

## 手順

```sh
npm install
npm run setup:converter -- --accept-mojang-eula          # Java 26.3 のワールド用
npm run setup:converter -- --accept-mojang-eula 1.20.4   # 旧版のワールドは、その版も指定する
npm run build:runtime-host
npm run convert:world -- <配布ZIP>
```

## 入力と出力

- 入力は配布 ZIP か、`level.dat` のあるワールドのディレクトリ。ZIP は展開しなくてよい。`level.dat` を探し、その中だけを読む。なければ、ZIP の中の ZIP を2段まで探す
- ZIP にワールドが複数あれば、候補を表示して止まる。変換するものを展開し、そのディレクトリを指定する
- 出力先は `--out <出力.mcworld|ディレクトリ>` で指定する。省略すると、入力の隣に `<入力の名前>.mcworld` を作る（`map.zip` なら `map.mcworld`）。レポートは `<出力>.report.json` と `<出力>.report.md`。既にある出力は上書きしない
- ZIP 内の名前は UTF-8 と CP932（日本語版 Windows の ZIP）を読める。リンク、外へ出るパス、暗号化、上限を超える大きさの ZIP は変換しない
- 生成するパックは安定版の Script API だけを使うため、統合版で Beta APIs などの実験設定を有効にする必要はない

変換には Mojang が配布する `server.jar` から生成したデータを使う。[Minecraft EULA](https://aka.ms/MinecraftEULA) を読み、
同意する場合だけ `--accept-mojang-eula`（または環境変数 `JE2BE_ACCEPT_MOJANG_EULA=1`）を付ける。付けなければ、何も取得せずに終わる。
開発・検証用の `setup:servers`・`setup:grammars` と実サーバーテストは、所有者の承認に基づいて自動で同意する。

`npm run` の `--` がシェルに取り除かれてオプションが届かない場合は、スクリプトを直接実行する。

```sh
node tools/setup-converter.ts --accept-mojang-eula
node packages/converter/src/cli.ts convert <配布ZIP>
```

| 用意するもの | 場所 |
| --- | --- |
| Chunker の CLI | `servers/tools/` |
| 指定した版と固定版の文法・ブロックの状態・`server.jar` | `servers/grammars/<版>/` |
| 固定版のデータ生成レポート | `servers/reports-<版>/` |
| Geyser の対応表と許諾表示 | `servers/mappings/` |

## Java の選び方

`setup:converter` と `convert:world` は次の順に探し、最初に使えるものを選ぶ（`packages/converter/src/java-runtime.ts`）。

1. `--java <java のパス>`。ファイルがなければ、ほかの Java で代用せずエラーにする
2. `servers/jre/bin/java`（Windows は `java.exe`）
3. `JAVA_HOME` の `bin`
4. `PATH`

3 と 4 は `java -version` で 25 以上と確かめたものだけを使う。見つからなければ、使えなかった Java とその版を表示する。

## 確かめた範囲

- 実測（Linux x64、2026-12-13、#731）: 空の `servers/` から `setup:converter` だけで Java 26.3 の配布マップ1本を変換した。変換レポートは `setup:servers` で用意した環境と、出力パスと変換器の版を除いて一致した
- 単体テスト（`java-runtime.test.ts`）: Windows の `java.exe`・`JAVA_HOME`・`Path` と macOS の探し方を、ファイルと版を模擬して確かめた
- **未確認**: 実際の Windows・macOS での動作（#929 で確かめる）

未確認の環境では、上の手順に続けて次を確かめる。

1. `servers/jre` がなく、`JAVA_HOME` か `PATH` に Java 25 がある状態で `setup:converter` が終了コード 0 で終わり、使った Java のパスが表示される
2. `servers/` に `bedrock-*`・`java-carpet-*` がない
3. `convert:world` が `.mcworld` と `.report.json`・`.report.md` を作る
4. Java 25 を外すと、入手先と `--java` を案内するエラーになる
