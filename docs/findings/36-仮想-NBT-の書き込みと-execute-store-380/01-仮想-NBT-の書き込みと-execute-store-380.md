## 仮想 NBT の書き込みと execute store（#380）

Java 26.3 の [entity-nbt-write の正解](../../../scenarios/datapack/entity-nbt-write.java.json) と BDS 1.26.66.1 の変換済みワールドを照合した。防具立てへの位置・向き・速度の全体と成分の更新、負の添字、storage・entity・block からのコピー、結果と成否の格納、復元した Java UUID の4成分が一致した。両方で、上空へ移動させて下向き速度を指定すると3 tick 後に開始位置より下がった。Java では防具立ての NBT に `Dimension` はなかった。BDS の模擬プレイヤーからは `minecraft:overworld` を読み取れた（[Script API ホスト実機テスト](../../../packages/runtime-host/src/host.servers.test.ts)）。

BDS の防具立てでは、再適用した yaw 45.5° と pitch −30.25° を3 tick 後に Script API で読み返せた。実速度 `[0.125, -0.25, 0.125]` と1 tick の Y 変位 −0.25 も同テストで一致した。直接 API を試した際は `clearVelocity` と `applyImpulse` の連続呼び出し後、最後の速度が次の物理 tick に現れた。同じ tick に `tryTeleport` すると、防具立てと豚ではさらに1 tick 遅れた。Java と同じ tick に値を読み返す命令には最後の指定値を返す。Java の Motion ロードでは絶対値が10を超えた成分がゼロになり、両エディションでこの挙動を確認した。

Java 26.3 では `fall_distance` を 3.5 に変更して10倍で読み、35を得た。旧名 `FallDistance` のマージは成功したが、そのフィールドは読み返せなかった。BE では両方の名前を理由付きで診断する。物理的な落下距離に対応する API は固定版の型定義に見当たらない。

看板は `is_waxed` への数値格納でワックス状態が変わった。チェストではスロット 5 と 9 にアイテムがあるときに `Items[0].count` がスロット 5 の個数を指した。結果の 2 を2倍して格納すると4個になり、失敗の成否を格納すると Java 26.3 では1個になった。BDS でも同じ値を確認した。配布マップの固定版文法による再集計では、`execute store … block` が解釈できた9件はすべて旧版の `Items[n].Count` だった。登録した台帳行は、実際に公開しているフィールドの範囲を記載している。

旧版の `Items[0].Count` は Java 1.20.4 でスロット 5 のスタックを4個にし、続くゼロ指定でそのスタックを取り除いた。次の `Items[0]` はスロット 9 の7個を指した。BDS のホスト実機テストでも、旧版のパスを使って4個へ変更し、ゼロで対象スロットだけが空になることを確認した。
