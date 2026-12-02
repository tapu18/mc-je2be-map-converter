## execute on の関係参照（#378）

Java 26.3 と BDS 1.26.66.1 を起動する [execute-on.servers.test.ts](../../../packages/runtime-host/src/execute-on.servers.test.ts) で照合した。BDS はネイティブの `execute on` 8 形をいずれも `on` で構文エラーにした。

- ボートのニワトリ2体には `passengers` が1回ずつ処理を実行し、続く `vehicle` はそれぞれ同じボートを返した。実行位置とディメンションを先に設定しても `vehicle` の後まで保持された。乗客も実行者もいないケースでは後続命令が走らず、`store success` の値は保持された。
- 矢からの `origin`、ウシからの `leasher`、オオカミからの `owner`、アイアンゴーレムからの `target` は両版で対象につけたタグに到達した。発射元は防具立て、AI の標的はゾンビ。リード保持者と飼い主は Java では防具立て、BDS では GameTest の模擬プレイヤーで作った。
- ニワトリだけを乗せたボートでは両版とも `controller` による処理が走らなかった。BDS では1席目の模擬プレイヤーが選ばれた。Java のプレイヤー騎乗とは未照合。
