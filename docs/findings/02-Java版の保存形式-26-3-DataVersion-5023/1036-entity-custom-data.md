# #1036 エンティティのカスタム `data`

Java の実サーバーで `interaction`・`marker`・`pig` を `data:{room:"…",structure:"1 2 3"}` 付きで召喚した。`data modify … data.room set value`、`data merge entity … {data:{extra:1s}}`、`execute as … run function … with entity @s data` を実行し、ワールドを保存・停止・再起動してから `data` を読み返した。

| Java 版 | `interaction` と `pig` | `marker` |
| --- | --- | --- |
| 1.21.4 | 召喚直後も再起動後も `data` がなく、マクロが失敗する。書き込み命令の成否は成功を返した | 初期値・マクロ・変更後の保存値を確認。空でも `data` を読めた |
| 1.21.5・1.21.11・26.3 | 初期値・マクロ・変更後の保存値を確認 | 同左 |

1.21.5 以降の測定版では、3 種とも `data` を整数または空の複合タグに置き換える命令は成功を返し、直後の `data get entity … data` は失敗した。版の境界は Mojang の Entity Data の記載と一致する。[Java Edition 1.21.5 リリースノート](https://www.minecraft.net/ja-jp/article/minecraft-java-edition-1-21-5)

測定手順と版別の出力は [datapack/entity-custom-data-java](../../../scenarios/datapack/entity-custom-data-java.json) のシナリオと同名の `.java*.json` に記録した。各版の再実行には `npm run setup:grammars -- 1.21.4 1.21.5 1.21.11` と `JE2BE_JAVA_VERSION=<版>` を使い、Vitest のテスト名を `scenario datapack/entity-custom-data-java.*java` に絞る。26.3 は版指定を省く。

## Java 26.3 と BDS 1.26.70.3 の照合

[convert/interaction-data](../../../scenarios/convert/interaction-data.json) は Java ワールドに保存した個体と、変換後の関数がマクロで召喚する個体を使う。保存個体の文字列・long・int 配列、召喚した個体の short とその型付き照合、`data modify` による更新、リストへの追加、複合タグのマージ、`data merge entity` による `response` と `data` の同時更新を比較する。更新結果と `function … with entity @s data` で展開した文字列は、BDS 再起動後にも比較する。タグ未指定、最後の要素の削除、空の複合タグ、整数への置き換え、ルートの削除では `data` が読めないことも確認する。
