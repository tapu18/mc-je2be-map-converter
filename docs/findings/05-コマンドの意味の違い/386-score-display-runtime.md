# スコアボードの表示メタデータと投影（#386）

Java 26.3 / BDS 1.26.66.1。根拠は `packages/runtime-host/src/score-display.servers.test.ts`、`packages/bridge/src/scoreboard-display.servers.test.ts`。PM の方式・範囲は #564。

- Java の保存データから、目的の静的表示名、通常表示スロット、保持者別名、数値を各操作後に取得し、中核と一致した。戻り値と成否も execute store で測定し一致した。同じ表示名の再設定、未設定スロットの解除、新しい保持者への別名設定、別名解除と reset を含む。保存状態を確定して中核へ戻した結果も一致した。
- BDS の目的表示名と identity 表示名への直接代入はともに拒否された。
- スコアを持つ最後の目的をそのまま削除・再作成した場合、保存していた identity への書き込みが invalid participant で失敗した。退避用目的に既存 identity を保持してから再作成すると、オフラインプレイヤー（23）・読み込み済み armor_stand（31）の identity ID と値を保持した。同じ関数での reset→表示名変更では削除した値が復活せず、偽プレイヤーの値（17→22→24）、通常 sidebar、目的表示名、別名と trigger 有効化状態も保持した。
- 実体の名前文字列を removeParticipant に渡すと armor_stand の identity を取り除いていた。削除対象を FakePlayer 型に限定すると、目的再作成後も同じ entity identity ID だった。
- restricted 実行で値を24・表示名を Queued へ更新した時点では BE は22・Changed のままで、writable な同期で両方が更新された。
- BDS を停止して同じワールドを再起動した後、確定世代から表示名・sidebar・別名・数値・trigger 有効化状態が復元された。
- 別名は中核と保存状態に存在するが、実際の BE identity の表示名は元の保持者名のままだった。目的の静的表示名以外の描画一致は検証していない。
- Java 専用の表示形式を BDS が拒否した各操作後も、元の偽プレイヤーの数値17は保持された。これは省略時の数値保持の確認であり、別の描画方式の不可能性を示すものではない。

`players enable` の Java の正解と中核・BDS の照合は #446 の `scenarios/datapack/score-multiple-sources.java.json` と `docs/findings/05-コマンドの意味の違い/446-score-multiple-sources.md` を引き継ぐ。
