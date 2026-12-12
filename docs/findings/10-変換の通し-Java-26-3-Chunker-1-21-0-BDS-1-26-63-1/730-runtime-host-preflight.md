# #730 変換 CLI のランタイム事前検査

追跡対象のソースだけを一時ディレクトリに展開し、`npm ci` の後に、人工の `level.dat` を持つ入力で検証した。`packages/runtime-host/pack/scripts/main.js` がない状態では、`npm run convert:world` と `node packages/converter/src/cli.ts convert` の両方が `npm run build:runtime-host` を案内して終了コード 1 で止まり、ワールド・レポートを作らなかった。案内されたコマンドは `main.js` を生成し、次の変換呼び出しは Java など残りの資材の検査に進んだ。

Chunker 呼び出しと作業コピーが行われないことは `convert-output.test.ts` の `reports the build command for a missing runtime bundle before staging or running Chunker` で確認する。ビルド済みの状態では `convert-cli.servers.test.ts`、`convert-report.servers.test.ts`、`bundle.servers.test.ts` が Linux で通った。Windows 上の実行は未確認。
