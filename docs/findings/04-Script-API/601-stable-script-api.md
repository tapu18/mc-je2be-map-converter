# 安定版 Script API での変換ワールド起動（#601）

Java 26.3 で作ったテストワールドを変換し、BDS 1.26.66.1 で測定した。生成した `je2be_init` の manifest は `@minecraft/server` 2.11.0 と `@minecraft/server-ui` 2.0.0 を要求する。

## Beta APIs 無効のワールド

[変換ワールドの実機テスト](../../../packages/bridge/src/output-world.servers.test.ts) は、出力の `level.dat` を保ったまま BDS を起動し、次を確認した。

- 起動時に初期化ログが出て、保存済みのスコア `kept` は 42 になった。常時読み込み範囲を追加する前に観測できた。
- カスタムコマンド `je2be:run` から呼んだ関数が storage に 17 を書き、予約した処理がチェストの先頭枠にダイヤモンド4個を置いた。後続のアイテム条件で個数を照合した。
- 再起動後の関数が storage の 17 を読み出し、手動で変更したスコア 99 も残った。初期化パックの参照を外した比較ワールドではスコアは作られなかった。
- `execute on target` はデータパックとコマンドブロックの変換レポートに現れ、カスタムコマンドから実行すると BDS コンソールに `unsupported execute on target (stable Script API)` が出た。[Java と BDS の比較テスト](../../../packages/runtime-host/src/execute-on.servers.test.ts) では Java のオオカミ所有者やボート乗客に対応する既存の関係を引き続き観測し、AI の攻撃対象については Java でのみ末尾の命令が起動した。

[接続クライアントでの実測](601-stable-client.mjs) では、別の変換済みワールドを同じ BDS で起動し、NetherNet のローカル接続で `StableProbe` を参加させた。`je2be:run` が呼んだ `tellraw` のクリック選択肢を、クライアントがタイトル「選択してください」、ボタン「Pick」のフォームとして受け取った。先頭のボタンを返すと `choice` は 3 になった。ダイヤモンド2個を付与すると、`inventory_changed` で達成した進捗の報酬関数が走り、`probe` は 1 になった。別々に変換した3回の試行で、同じフォームとスコアを観測した。各起動ログに有効な実験は表示されなかった。

クライアント実測を再現する場合は、リポジトリ直下でサーバー・マッピング・パックを準備し、固定 Java 文法も生成してから以下を実行する。クライアントは一時ディレクトリに入れ、BDS と Java の試験用コピーを使う。

```sh
npm run setup:grammars -- 26.3
probe_dir=$(mktemp -d)
npm install --prefix "$probe_dir" --ignore-scripts bedrock-protocol@3.61.0
NODE_PATH="$probe_dir/node_modules" node docs/findings/04-Script-API/601-stable-client.mjs
```

## Beta APIs を使った保存データからの再起動

変換済みワールドのコピーで `gametest`、`experiments_ever_used`、`saved_with_toggled_experiments` を 1 にして起動した。BDS は有効な実験に `gtst` を表示した。スコアを 123 に変更し、停止して保存した後も3フラグは 1 だった。

保存済みワールドを別のディレクトリへ複製し、`level.dat` の `experiments` から3フラグだけを削除した。`level.dat_old` とワールド DB を保持したまま BDS で再起動すると、有効な実験に `gtst` は出ず、安定版の初期化パックのカスタムコマンドが動作した。保持スコアは 123 のままで、停止後に読み直した3フラグはいずれも有効になっていなかった。この検証は Beta APIs のみを有効にしたテストワールドで行った。他の実験によって保存されたデータは検証範囲外。

## 擬似プレイヤーを使う実機シナリオ

[PR CI の `scenarios-4`](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/47213800050/job/144638078453) で、`datapack/execute-score-holders` が擬似プレイヤーの起動待ちで失敗した。BDS 1.26.66.1 で再現すると、初期化パックと観測用ブリッジは起動し、擬似プレイヤー用パックは `2.12.0-beta` の読み込みを `the Beta APIs experiment is not enabled` で拒否された。

[シナリオの起動処理](../../../packages/bridge/src/scenario/load-tick.ts) で擬似プレイヤー用パックをロードするとき、BDS が使うテスト用コピーに `betaApis: true` を指定した。BDS は `gtst`、プレイヤー `Probe` のスポーン、`JE2BE_SIMULATED_PLAYER_READY` を出力し、シナリオのスコアは Java の正解データと一致した。
