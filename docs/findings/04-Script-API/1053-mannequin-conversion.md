# 保存・召喚した mannequin の Java／BDS 照合（#1053）

Java 26.3、Chunker 1.21.0、BDS 1.26.70.3、安定版 Script API 2.11.0。[合成入力の実サーバーテスト](../../../packages/bridge/src/mannequin-convert.servers.test.ts) が、Java で保存してから変換した個体、NBT 付き通常召喚、UUID 引数を展開するマクロ召喚を照合した。

| 操作 | 観測 |
| --- | --- |
| 保存個体の初期配置 | 位置、yaw 37°、ランタイムの pitch −12°、タグ、スコア 17、屈み、スケール 1.2、主手のネザライトのブーツを確認した。 |
| 通常／マクロ召喚 | Java と同じ位置・回転・タグ・姿勢の個体がそれぞれ 1 体できた。 |
| 型による選択と除去 | 足元が金ブロックの 3 体がランタイムの `execute as … at …` に一致した。同条件の通常の防具立ては数に含まれなかった。BE に書き換えたネイティブ命令はマクロ召喚個体を選んだ。ランタイムの `kill @e[type=mannequin]` で 3 体が消え、防具立ては残った。 |
| NBT の更新 | Java と BDS で、通常召喚個体を屈みにしてブーツを持たせ、保存個体を立位にして主手を空にした。姿勢は同期プロパティ、装備は BDS の `hasitem` で読んだ。 |
| BDS 再起動と再配置の再試行 | 初期化の進捗だけを消して再起動した。再配置が走った後も 3 体の BE ID と観測値が一致した。 |

BDS の `getRotation()` は、初期設定した mannequin の pitch を 0° として返した。変換後のランタイムは保存した値を使う。クライアントには頭の角度を同期プロパティで渡すため、BDS の定義では float の既定値を `0.0` と書く。`0` では型不一致になり、同じ定義の姿勢プロパティも登録されなかった。

`data merge entity` の近似診断は、型を直接指定したセレクタと、同じコマンドの `execute as` で型が分かる `@s` で確認した。タグだけで防具立てを選ぶ [`datapack/entity-item-nbt`](../../../scenarios/datapack/entity-item-nbt.json) では修正後に Java と BDS の必須観測 8 件が一致した。

スキン・姿勢の描画、見かけのスケールと当たり判定はクライアント確認の範囲に残る。合成ワールドは `JE2BE_ACCEPTANCE_ARTIFACTS=/tmp/je2be-1053-acceptance npx vitest run --config vitest.servers.config.ts packages/bridge/src/mannequin-convert.servers.test.ts` で出力できる。再生成時は空の出力先を指定する。クライアントで `mannequin-1053.mcworld` を開き、`/tp @s 3.5 -48 8.5` で保存済みの屈み個体を観察する。次に `/summon je2be:mannequin 6.5 -50 4.5` で立位個体を並べ、固定スキンと姿勢の違いを確認する。
