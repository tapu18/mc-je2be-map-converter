## interaction のクリックと当たり判定（#490）

- Java 26.3（Fabric + Carpet）では `response:0b` と `1b` の双方で、右クリックが `interaction`、左クリックが `attack` に実行者の UUID（int 配列）と `timestamp`（long）を書いた。tick 関数で初めて見えた時刻を記録し、`nbt=`、`if data`、`data remove` を確認した。Carpet 操作では `player_interacted_with_entity` の進捗・報酬は発火せず、対照の明示的な `advancement grant` では報酬関数が書き込み済みの値を読んだ。根拠は [Java 実サーバーテスト](../../../poc/interaction/java.servers.test.ts)。
- BDS 1.26.66.1 の GameTest では、パックのカスタム個体への右クリックと同じ Script tick に定義イベントが発火した。試行では `playerInteractWithEntity` の before / after は観測されなかった。左クリックでは `entityHurt` の before をキャンセルした後も、同じ tick の `entityHitEntity` の after から攻撃者・対象を取得して仮想 `attack` を書けた。防具立ては左クリックでは通知があり、試した右クリックでは得られなかった。
- カスタム個体の当たり判定を 0.5 × 0.5 から 2.5 × 1.5 に変えると、幅と高さを個別に測る2本のレイが外れから命中に変わった。両候補とも BE の実体型を使うネイティブチェーンで選べ、再起動後にも型付き寸法・応答・UUID・攻撃データを読み直せた。右クリックの下流は帰属済みの試験入力を使い、その tick に保存値を進捗の試験用受信口から読み、削除後の不在を確認した。根拠は [BDS 実サーバーテスト](../../../poc/interaction/bedrock.servers.test.ts) と [結果](../../../poc/interaction/results.json)。
