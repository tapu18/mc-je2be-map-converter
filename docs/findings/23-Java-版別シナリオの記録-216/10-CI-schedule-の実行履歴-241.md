### CI schedule の実行履歴（#241）

2026-11-24 の調査時点で `gh run list --workflow ci.yml --event schedule --limit 100` に表示された実行は [run 45323204840](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/45323204840) のみだった。UTC 11月24日 03:59:11 に作成・開始され、04:10:38 に成功した。`check` と `servers / result` も成功した。CI の cron は `23 18 * * *` で、直前の予定は 11月23日 18:23 UTC。予定との対応は履歴から直接確認できない。11月22日 18:23 UTC の予定に対応すると特定できる実行は見つからなかった。
