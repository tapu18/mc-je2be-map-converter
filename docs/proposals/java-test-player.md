# Java の検証サーバーにプレイヤーを入れる手段（未承認の提案）

#363（親 #113 の層3）の調査結果。外部ツールを入れるかどうかは所有者が決める（#113 の本文）。この文書はその判断の材料であり、採用は決まっていない。

調査日：2026-11-29。対象：Java 26.3（protocol 777、DataVersion 5023。`servers/java-26.3/server.jar` の `version.json`）。

## 確度の書き方

- **実測**：リポジトリの外の使い捨ての場所（`/tmp`）に入れて、26.3 のサーバーを `online-mode=false`・平坦ワールド・`-Xmx1G` で起動して確かめた。リポジトリと `package.json` は変えていない。実行したコマンドと出力は下の「試した手順」に書く
- **未確認**：README、リリース一覧、配布物のメタデータ、Issue を読んだだけ。入れて動かしてはいない

## 結論

**推奨：Fabric + Carpet の偽プレイヤー（`/player`）を、正解データを取るサーバーとは別の「操作検証用サーバー」に限って使う。**

- 26.3 で動くのは、今の候補のうち Carpet だけだった（実測）。Mineflayer の最新リリースは 26.3 に接続できない（実測）
- Carpet のリリースは Java の版の公開と同じ日に出ている（26.3 は 2026-09-15。未確認、リリース一覧から）。対象の 1.20.4〜26.3 の全版に配布物がある（未確認、Modrinth の一覧から）
- 偽プレイヤーはサーバー内のプレイヤーとして扱われ、`@a` に入り、`xp`・`clear`・`spawnpoint`・`advancement`・`attribute`・`title` が効いた。ボタンの右クリックも `/player <名前> use once` で押せた（実測）
- 弱点は2つある
  1. **素の Java と一致を確認できたのは、既存シナリオが指定した観測値の範囲。** 素の Java 26.3 と既定設定の Fabric + Carpet 入りの Java 26.3 で、プレイヤー不在の51シナリオが3回とも一致した（実測）。偽プレイヤーの参加や操作を含む挙動は、プレイヤーを使う個別の検証で確かめる。[#458 の実測](../findings/43-素の-Java-と-Carpet-のシナリオ比較-458/01-素の-Java-と-Carpet-のシナリオ比較-458.md#素の-java-と-carpet-のシナリオ比較458)
  2. **偽プレイヤーにはネットワークの接続がなく、受け取ったチャットやタイトルを読めない。** `tellraw @a` の文はサーバーのログに出なかった（実測）。#113 で提案されたテキストの比較には、別の手段（26.3 に対応したあとの Mineflayer、または自前のクライアント）が要る

Mineflayer は 26.3 の対応が PR の段階にある（未確認、[mineflayer#4213](https://github.com/PrismarineJS/mineflayer/pull/4213)）。リリースされたら、テキストを受け取る用途に限って比べ直す。

## 候補の比較

| 項目 | A. Mineflayer（Node のボット） | B. Fabric + Carpet の `/player` | C. 自前の最小クライアント | 参考：HeadlessMC（本物のクライアントを画面なしで動かす） |
| --- | --- | --- | --- | --- |
| ライセンス | mineflayer は MIT、minecraft-protocol は BSD-3-Clause、minecraft-data は MIT（未確認、npm の `license` 欄。4.39.0 / 1.68.0 / 3.119.0） | Carpet は MIT（未確認、配布物の `fabric.mod.json` と GitHub）。Fabric Loader・Fabric API は Apache-2.0（未確認、GitHub） | 自前のコードはこのリポジトリの条件。下地に MCProtocolLib（Java）を使うなら MIT（未確認、GitHub） | MIT（未確認、GitHub）。動かすのは Mojang のクライアントそのもの。クライアントの利用条件は未確認 |
| 保守の状況 | 最終リリースは 4.39.0（2026-09-06）。リポジトリは更新中（最終 push 2026-11-14）（未確認、GitHub） | 最終リリースは v26.4-beta-7（2026-11-19）。リポジトリは更新中（最終 push 2026-11-24）（未確認、GitHub） | 自分たちで保守する | 3.0.0-RC9（2026-11-16）。最終 push 2026-11-28（未確認、GitHub） |
| 新しい版への追従の速さ | 遅い。1.21.11（2025-12-09）→ 4.35.0（2026-02-13）で約2か月、26.1（2026-03-24）→ 4.38.0（2026-08-27）で約5か月。26.2 に対応したリリースはない。26.3 は公開から 75 日たっても未リリース（未確認、Mojang の版一覧と GitHub のリリース・history.md） | 速い。26.1 → v26.1（2026-04-02）、26.2 → v26.2（2026-06-16、同日）、26.3 → v26.3（2026-09-15、同日）（未確認、Mojang の版一覧と GitHub のリリース） | 版ごとにパケットの差分を自分たちで追う | 未確認 |
| 26.3 への対応 | **不可（実測）**。版を指定しないと `No data available for version 26.3`、`version: '26.1'` を指定すると `multiplayer.disconnect.incompatible` で切られた。対応は PR の段階（mineflayer#4213、minecraft-protocol#1553、minecraft-data#1345 など、すべて未マージ）。26.3 のサーバーは `client_tick_end` を送らないボットを約1.5秒で切るという報告もある（未確認、[mineflayer#4189](https://github.com/PrismarineJS/mineflayer/issues/4189)） | **可（実測）**。`fabric-carpet-26.3+v260915.jar` と Fabric Loader 0.20.1 で起動した | MCProtocolLib の main は `protocolVersion(777)`・`"26.3"`（未確認、`MinecraftCodec.java`）。ただし GitHub の最新リリースは 1.21.4-1（2025-01-18）で、26.3 版はリリースされていない | 未確認 |
| `online-mode=false` | 必要（オフライン認証で接続する）。26.3 では接続できないので、動作は未確認 | 偽プレイヤーはネットワークを通らないので関係しない。`online-mode=false` のサーバーで動いた（実測） | オフラインのログインだけを作ればよい（未確認） | オフラインのアカウントで起動できるとされる（未確認） |
| ログイン | 26.3 は不可（実測）。26.1 以前は API がある（未確認、README） | `/player <名前> spawn at x y z` で `logged in` と `joined the game` がログに出た（実測） | ログイン・設定段階（registry data など）・keepalive・テレポートの確認を自前で書く（未確認） | 本物のクライアントなので可（未確認） |
| 移動 | API がある（未確認） | `/player <名前> move forward` などの副命令がある（未確認、配布物の `carpet/commands/PlayerCommand.class` に `move`・`forward`・`backward`・`left`・`right`・`look`・`turn`・`sneak`・`sprint`・`hotbar` の文字列がある）。`look at` は実測で使った | 位置のパケットと、26.3 では `client_tick_end` も要る（未確認、mineflayer#4189） | 可（未確認） |
| 右クリック | API がある（未確認） | `/player Bot1 look at 1 -60 0` → `/player Bot1 use once` で、床の石のボタンが `powered=true` になった（実測） | パケットを自前で組む（未確認） | 入力の注入が要る（未確認） |
| アイテムの使用 | API がある（未確認） | `use` はブロックへの右クリックとして動いた（実測、ボタン）。持っているアイテムを使う動き（食べる、投げる）は試していない（未確認） | 同上 | 同上 |
| インベントリの読み取り | ボット側で読める（未確認） | サーバー側で `data get entity Bot1 Inventory` を読める（実測）。`give`・`clear` の結果も読めた | パケットを自前で解く（未確認） | 未確認 |
| 受け取ったチャット・タイトルの読み取り | できる（未確認、README）。テキストの比較には向く | **できない**。`tellraw @a` の文はログに出ず、`title` は「Showing new title for Bot1」だけ（実測） | チャットのパケットを解けばできる（未確認） | 画面を読む必要がある（未確認） |
| CI に入れたときの依存 | npm の依存が 85 パッケージ（実測、`npm i mineflayer@4.39.0` の `node_modules`） | Fabric のサーバー起動 jar 約 180 KB、Carpet 約 1.5 MB。初回の起動で Fabric が約 46 MB のライブラリと約 61 MB の再マップ済み jar を作る（実測）。キャッシュすれば2回目以降は取得なし（推定） | 依存は少ないが、実装と保守の量が大きい | クライアントの jar・アセット・LWJGL が要り、重い（未確認） |
| CI に入れたときの時間 | 26.3 では測れない | 起動は素のサーバー約 6.6 秒に対して約 8.1 秒（実測、2回目の起動、ワールド生成済み、同じ機械で1回ずつ）。初回は取得と再マップを含めて約 12 秒（実測） | 未確認 | 未確認 |
| Java の版を足すときの手間（1.20.4〜26.3） | 対応はリリースの順で、1.20.5・1.21・1.21.2・1.21.7・1.21.10 は同じプロトコルの隣の版（1.20.6 など）で代用する形になる（未確認、minecraft-data の `protocolVersions.json` と `testedVersions`）。26.2・26.3 はリリースがない | 対象の 1.20.4〜26.3 の全 18 版に Carpet の配布物がある（未確認、Modrinth の API の `game_versions`）。版ごとに Carpet の jar を `tools/servers.json` のように固定する。Fabric Loader の対応も版ごとに確かめる | 版ごとにプロトコルの差分を実装する。最も高い | 未確認 |
| 正解データの意味 | 素のサーバーのままなので、正解の意味は変わらない | **観測ごとに一致を確認する**。偽プレイヤーの参加や操作を含む挙動は未確認 | 素のサーバーのままで変わらない | 素のサーバーのままで変わらない |

ほかに、Paper などのサーバーと NPC のプラグイン（例：Citizens。ライセンスは OSL-3.0、未確認、GitHub）や、ViaVersion で古いプロトコルのボットを通す方法もある。どちらもサーバーが素の Java ではなくなり、B と同じ弱点を持ったうえで、変わる範囲が B より広い（推定：Paper はゲームの動きにも手を入れる）。そのため比較から外した。

## 推奨の条件と後続

推奨（B）を採るなら、次を後続の Issue にする（所有者の判断のあと）。

1. **素のサーバーとの一致を確かめる。** 既存のシナリオ（`scenarios/`）を、素の 26.3 と Carpet 入りの 26.3 で流し、`JavaServer.dump()` の結果が一致することを確かめる。一致しないシナリオがあれば、その性質は Carpet のサーバーで正解を取らない。[#458 の実測](../findings/43-素の-Java-と-Carpet-のシナリオ比較-458/01-素の-Java-と-Carpet-のシナリオ比較-458.md#素の-java-と-carpet-のシナリオ比較458)
2. **ブリッジに操作検証用のサーバーを足す。** `tools/servers.json` に Fabric Loader と Carpet の版と SHA を固定し、プレイヤーが要るシナリオだけをこのサーバーで流す。普段の正解データは素のサーバーのまま取る
3. **テキストの受け取りは別に扱う。** Mineflayer の 26.3 対応がリリースされたら、テキストの比較用に A を比べ直す。それまでは、テキストは構文の受理だけを確かめる（今の `docs/findings.md` の範囲）

## 待つあいだの代わりの手段

プレイヤーが要らない形に置き換えられるかどうかを、命令ごとに書く。置き換えると「その命令がプレイヤーに効くか」は確かめられない。確かめられるのは、周りの仕組み（スコア、条件、分岐）だけである。両エディションでの動作はどれも未確認。

| 命令・状態 | 置き換え | できるか |
| --- | --- | --- |
| `clear`（アイテムを消す・数える） | Java は `item replace entity <mob> weapon.mainhand with air`、数えるのは `execute if items entity <mob> weapon.mainhand <アイテム>`。BE は `replaceitem entity <mob> slot.weapon.mainhand 0 air` と `hasitem` のセレクター | 一部。mob の手と防具の枠だけで、プレイヤーのインベントリ全体を探す `clear` の数の返り方は再現できない |
| `give` | 地面に `summon item`、または mob やチェストに `item replace`（BE は `replaceitem`） | 一部。拾う動きと、インベントリが満杯のときの動きは再現できない |
| `effect` | タグを付けた mob に与える（#319 で使用中） | できる |
| `attribute` | mob に使う（Java）。BE には `attribute` の命令がない（未確認） | Java だけ |
| `tp`・`execute as @a at @s` | タグを付けたアーマースタンドなどを `@e[tag=…]` で選ぶ | 一部。`@a`・`@p`・`@r` の並び順、死んでいるプレイヤー、観戦モードの扱いは確かめられない |
| ボタン・レバー・感圧板 | `setblock` で押した状態を置く（#335 で使用中） | 一部。押してから戻るまでの時間は確かめられない |
| `tellraw`・`title` | なし。構文の受理だけを確かめる | できない |
| 経験値（`xp`、`level` のスコア） | なし | できない |
| リスポーン位置（`spawnpoint`） | なし | できない |
| 進捗（`advancement`、`advancements=` のセレクター） | なし | できない |
| `trigger`、統計のスコア（`minecraft.used:…` など）、ゲームモード、エンダーチェスト、空腹度 | なし | できない |

## 試した手順

すべて `/tmp/je2be-363-probe` で行い、終わったあとワールドを消した。サーバーは標準入力の FIFO から命令を送った。

1. 素の 26.3：`servers/java-26.3/server.jar` を写し、`server.properties` に `online-mode=false`、`level-type=minecraft:flat` を書いて起動した
2. Mineflayer：`npm i mineflayer@4.39.0`（実際の版は minecraft-protocol 1.68.0、minecraft-data 3.119.0）で、`createBot({ auth: 'offline' })` を版の指定なしと `version: '26.1'` の2通りで接続した。結果は上の表のとおり接続できなかった
3. Carpet：Fabric のメタデータの API から 26.3・Loader 0.20.1・インストーラー 1.1.2 のサーバー起動 jar を取得し、Modrinth から `fabric-carpet-26.3+v260915.jar`（SHA-512 の先頭 `7a479ba69eb5049c`）を `mods/` に置いて起動した。`fabric.mod.json` の依存は `minecraft >=26.3`・`fabricloader >=0.19.5`・`java >=25` で、Fabric API は要らなかった
4. Carpet のサーバーで送った命令と応答（抜粋）

| 送った命令 | 応答 |
| --- | --- |
| `player bot1 spawn at 0 -60 0` | `Bot1[local] logged in …`、`Bot1 joined the game`（名前の先頭が大文字になった） |
| `execute if entity @a` | `Test passed. Count: 1` |
| `xp add bot1 30 levels` → `xp query bot1 levels` | `Bot1 has 30 experience levels` |
| `give bot1 minecraft:diamond 5` → `clear bot1 minecraft:diamond 2` | `Removed 2 item(s) from player Bot1` |
| `execute store result score #n x run clear bot1 minecraft:diamond 0` | `#n has 3 [x]` |
| `spawnpoint bot1 5 -60 5` → `data get entity bot1 respawn` | `{pos: [I; 5, -60, 5], …}` |
| `advancement grant bot1 only minecraft:story/root` | `Granted the advancement [Minecraft] to Bot1` |
| `attribute bot1 minecraft:max_health base set 40` | `… set to 40.0` |
| `tellraw @a {"text":"hello"}` | ログに何も出なかった |
| `setblock 1 -60 0 minecraft:stone_button[face=floor]` → `player bot1 look at 1 -60 0` → `player bot1 use once` → `execute if block 1 -60 0 minecraft:stone_button[powered=true]` | `Test passed` |
| `player bot1 kill` | `Bot1 lost connection: Killed` |

起動時間は、ワールド生成済みの2回目の起動で、「Done」がログに出るまでを1回ずつ測った。揺れは測っていない。

## 出典

- Mineflayer：[GitHub](https://github.com/PrismarineJS/mineflayer)、[リリース](https://github.com/PrismarineJS/mineflayer/releases)、npm の配布物の `lib/version.js` と `docs/history.md`
- minecraft-protocol：[GitHub](https://github.com/PrismarineJS/node-minecraft-protocol)。minecraft-data：[GitHub](https://github.com/PrismarineJS/minecraft-data)
- Carpet：[GitHub](https://github.com/gnembon/fabric-carpet)、[リリース](https://github.com/gnembon/fabric-carpet/releases)、[Modrinth の版一覧の API](https://api.modrinth.com/v2/project/carpet/version)
- Fabric：[fabric-loader](https://github.com/FabricMC/fabric-loader)、[fabric（Fabric API）](https://github.com/FabricMC/fabric)、[メタデータの API](https://meta.fabricmc.net/v2/versions/game)
- MCProtocolLib：[GitHub](https://github.com/GeyserMC/MCProtocolLib)（`protocol/src/main/java/org/geysermc/mcprotocollib/protocol/codec/MinecraftCodec.java`）
- HeadlessMC：[GitHub](https://github.com/3arthqu4ke/headlessmc)
- Citizens：[GitHub](https://github.com/CitizensDev/Citizens2)
- Java の版の公開日：[Mojang の版一覧](https://piston-meta.mojang.com/mc/game/version_manifest_v2.json)
