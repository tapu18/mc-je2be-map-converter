# interaction の代替ランタイム（#491）

固定版 Java 26.3（Carpet）と BDS 1.26.66.1、`@minecraft/server` 2.12.0-beta.1.26.66-stable。試験入力は合成データのみ。

- `scenarios/convert/interaction.json` と `.java.json`：保存済みの interaction の幅2.5・高さ1.5、召喚した個体の幅0.5・高さ0.5を読み、幅変更、履歴の型付き照合、削除、別対象・範囲外の非一致を Java 正解と照合する。
- `packages/runtime-host/src/interaction.servers.test.ts` と `interaction-clicks.java.json`：Java Carpet の右・左クリックで UUID の int 配列とワールド時刻の long を取得する。右クリックの見張りは1回、削除後は0回、別対象と範囲外は0回。BDS は帰属付き右クリックを製品と同じ入口へ注入して同じ結果を照合し、左クリックは GameTest の実攻撃から照合する。保存個体と召喚個体の両方を対象にする。
- BDS の攻撃後も体力20。幅0.5のとき横0.9のレイは外れ、幅2.5へ変更すると命中し、0.5に戻すと外れる。横1.5の対照レイは外れる。生成していない幅3.14159への変更は失敗する。
- `interaction` 更新の後に進捗を通知すると、報酬関数からクリック履歴を読み取れる。個体の Java UUID、型付き `attack`、削除された `interaction`、タグは初期化の再試行を伴う BDS 再起動後も維持され、二重生成されない。
- GameTest の `interactWithEntity` は成功を返すが、プレイヤー付き `playerInteractWithEntity` 通知は0件。帰属付き入力の注入による成功と、GameTest の実右クリックの欠測は別に検証している。通常クライアント確認は #409 の PM 決定により #421 が受け持つ。

固定型定義の `PlayerInteractWithEntityAfterEvent` は player・target・beforeItemStack、`EntityHitEntityAfterEvent` は damagingEntity・hitEntity を公開する。`Entity.triggerEvent` による生成済み component group の切替と、`beforeEvents.entityHurt` のキャンセルを使用する。

最終のシナリオ2件（Java・BDS）とクリック試験2件（Java・BDS）は、同じ正解データで連続3回すべて成功した（4件×3回、75.96秒・74.78秒・75.80秒）。右クリックの帰属付き入力注入、実攻撃、進捗報酬の即時参照、初期化再試行を伴う再起動は各回で実行する。

PR #628 の初回 CI（[run 47250993917](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/47250993917/job/144766444162)）では、BDS クリック試験の初回・再試行とも報酬スコア `rewarded` が未作成で失敗した。`buildConvertedWorld` を直接呼ぶ経路にはデータパック変換用の文法準備がなかった。修正後は文法準備をこの共通ヘルパーで行い、テストでもデータパックの変換診断が空であることを確認する。ローカルの `servers/grammars/26.3` を退避した状態から実行したクリック試験2件（Java・BDS）は成功した（51.41秒）。

文法準備の修正後、同じクリック試験2件は連続3回成功（51.41秒・41.18秒・40.27秒）。変換シナリオ2件も成功した（35.11秒）。更新 CI（[run 47270376189](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/47270376189/job/144831257381)）は `spawnEntity<string>` に対して TS2558 を報告した。続く [run 47270791700](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/47270791700/job/144832598617) は `VanillaEntityIdentifier` の import に TS2305 を報告した。PR のマージ検証コミットでは、main の #601 による stable API 2.11.0 への移行が既に含まれていた。

main を取り込み、stable API 2.11.0 の `spawnEntity` へカスタム ID を文字列で渡す形に変更した。GameTest を追加するクリック試験だけは、BDS のテスト用コピーに `betaApis: true` を明示する。stable API でのクリック試験と変換シナリオの4件が成功し（79.57秒）、`npm run check` は93ファイル・651件成功した。
