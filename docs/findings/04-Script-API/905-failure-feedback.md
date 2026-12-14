# 失敗したコマンドがプレイヤーのチャットに出るか（#905）

BDS 1.26.70.3、`@minecraft/server` 2.11.0 で、2026-12-14 に測定した。OP と一般のプレイヤーの2人を接続クライアント（bedrock-protocol 3.62.0、NetherNet のローカル接続）で参加させ、届いた `text`・`command_output`・`toast_request`・`set_title` パケットを数えた。`commandBlockOutput` / `sendCommandFeedback` は on/on、on/off、off/on の3通りを試した。

| 失敗・出力の起こし方 | OP | 一般 |
| --- | --- | --- |
| コマンドブロックの BE コマンドが失敗（`setblock` の範囲外）、構文エラー | 届かない | 届かない |
| コマンドブロックから呼んだカスタムコマンドが `Failure` を返す（`message` あり・なし・空） | 届かない | 届かない |
| 同じく `undefined` を返す、例外を投げる | 届かない | 届かない |
| カスタムコマンドが `Success` を `message` 付きで返す | `commandBlockOutput` が on なら届く | 届かない |
| カスタムコマンドが `Success` を `message` なしで返す | 届かない | 届かない |
| スクリプトの `Dimension.runCommand`・`Player.runCommand` の失敗と、`message` 付きの成功 | 届かない | 届かない |
| スクリプトの `console.warn`・`console.error`・捕まえない例外 | 届かない | 届かない |
| 比較用: `say`・`tellraw @a`・`sendMessage` | 届く | 届く |

- `sendCommandFeedback` は、測った3通りの範囲では結果を変えなかった。
- コマンドブロックの `execute as @a run <カスタムコマンド>` は、実行者がプレイヤーになっても失敗は届かない。`message` 付きの成功は、実行した人数分が OP に届く。この行は別の実行で、接続クライアントは OP の1人、`commandBlockOutput` は on と off で測った。
- コンテンツログを画面に出すクライアントの設定は、この方法では測れない。

## 擬似プレイヤーでの観測

`@minecraft/server-net`（1.0.0-beta）の `beforeEvents.packetSend` は、GameTest の擬似プレイヤー宛ての `TextPacket` でも発火した。接続クライアントの OP と、`commandPermissionLevel` を 2 にした擬似プレイヤーを同時に置くと、8 種類のコマンドブロック × `commandBlockOutput` の on/off のすべてで、擬似プレイヤー宛てのパケット数は接続クライアントが受け取った数と一致した。

- BDS の既定の設定はこのモジュールを許可しない。`config/<スクリプトモジュールの UUID>/permissions.json` の `allowed_modules` に入れると、そのパックだけで使える。
- イベントから読めるのはパケットの種類と宛先で、本文は読めない。
- 擬似プレイヤーを2人置くと、2人宛ての `tellraw` の2通がどちらも1人目の名前になった。人数はパケットの数で数える。

`packages/runtime-host/src/failure-feedback.servers.test.ts` はこの方法で、失敗するランタイムの関数・コマンドブロックを動かしている間のチャットが 0 通であることを確かめる。同じ観測で、`message` 付きの成功が 1 通、`tellraw @a` が 2 通と数えられることも確かめる。
