## 旧形式の `block_state` を条件にした NBT パス（#1419）

Java 1.20.4 のサーバーで記録し、同じワールドを変換して BDS 1.26.71.1 で照合した（2026-12-25）。根拠は `packages/bridge/src/display-block-filter.servers.test.ts`。24 条件を `if` と `unless` の両方で比べ、成否がすべて一致した。クライアント描画は観測に含まない。

### Java 1.20.4 の規則

`stone_button` の `block_display` に対する `execute if data entity … {block_state:{…}}` の結果。

| 条件 | 結果 |
| --- | --- |
| 種類と状態がすべて同じ | 一致 |
| 状態の一部、または `Properties` ごと省く | 一致（部分一致） |
| 種類が違う、状態の値が違う、そのブロックにない状態を書く | 不一致 |
| 状態を文字列以外（`powered:1b`）で書く、`Name` の `minecraft:` を省く | 不一致 |
| 召喚か `block_state set value` で省いた状態を、既定値で条件に書く | 一致。保存値は全部の状態を持つ |
| `Properties:{}` | 状態を持つブロックには一致、状態のない `stone` には不一致 |

### 変換

- 26.3 の形は、状態のないブロックを文字列で持つ。`Properties` のない条件は、`blocks.json` で状態を持つブロックなら `{id:…}`、持たないブロックなら文字列と比べる。
- 省いた状態は、変換時に `summon` と `set value` の側へ既定値を書き足して合わせる。
- 変換前から置かれていた表示エンティティは、1.20.4 の保存値がすべての状態を持つため、そのまま一致した。

「巻き戻しサテライト ver1.4」（作者 Sukyakura）の変換では、`CMD_VERSION_UPGRADE` が 66 行から 42 行に減り、`button:return` の 24 行はすべて消えた。変換のレポートで確かめた。この作品を BDS で動かした確認はしていない。
