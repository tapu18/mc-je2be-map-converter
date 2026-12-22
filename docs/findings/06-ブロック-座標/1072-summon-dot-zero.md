# NBT 付き summon の `.0` 座標（#1072）

Java 26.3 と BDS 1.26.70.3 で 2026-12-22 に測った。根拠はシナリオ [convert/mixed-macro-chain](../../../scenarios/convert/mixed-macro-chain.json) と [Java の記録](../../../scenarios/convert/mixed-macro-chain.java.json)。修正後に3回流し、3回とも BE が Java と一致した。

関数から `summon armor_stand <座標> {NoGravity:1b,Tags:[…]}` を、マクロと静的な行の両方で実行した。マクロで置いた2体はその後 `tp @s ~2 ~ ~3` で動かした。

| 置き方 | 座標 | Java の最終座標 | 修正前の BE | 修正後の BE |
| --- | --- | --- | --- | --- |
| マクロ | `8.0 -60 8.0`（+tp） | `[10, -60, 11]` | `[10.5, -60, 11.5]` | Java と一致 |
| マクロ | `8 -60 16`（+tp） | `[10.5, -60, 19.5]` | 一致 | 一致 |
| 静的 | `12.0 -60 8.0` | `[12, -60, 8]` | `[12.5, -60, 8.5]` | 一致 |
| 静的 | `12 -60 16` | `[12.5, -60, 16.5]` | 一致 | 一致 |

- Java は `.0` 付きの x・z を中心に寄せず、整数を寄せる（[01-ブロック-座標](01-ブロック-座標.md) の結果と同じ）。
- 差はマクロに限らず、静的な NBT 付き summon でも出た。原因はランタイムのホストが解決済みの座標（`8.0` は数値の `8`）を `position.join(" ")` で BE の `summon` に渡し、BE が `8` を整数として中心に寄せていたこと。整数値に `.0` を付ける `nativeNumber` で書くように直した（`packages/runtime-host/src/execution-host.ts`）。
