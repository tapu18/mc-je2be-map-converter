# tp のピッチ保持とローカル座標（#427）

Java 26.3、BDS 1.26.66.1、`@minecraft/server` 2.12.0-beta.1.26.66-stable。[合成入力のテスト](../../../poc/entity-pitch/entity-pitch.servers.test.ts)を3回実行した。[各回の結果](../../../poc/entity-pitch/results.json)の `columns` が行配列の列名で、`delay` は設定直後からの Script API tick 差である。

## BDS の観測

通常の防具立て・豚・#484 のカスタム marker 候補（`probe:marker`、重力・衝突なし）に、ネイティブ `tp` で yaw 30°、pitch −60° を設定した。3種とも次のピッチになった（豚は下記の例外あり）。プレイヤーはいない。豚の AI は有効で、後半の yaw には回ごとの差があった。2026-12-07 に同じテストを3回再実行すると（#715）、うち1回で豚の pitch が tick 差4と5で 0 になり、表から外れた（防具立て・`probe:marker` は3回とも表のとおり）。豚の途中 tick の pitch は AI で揺れるため、テストは豚の pitch の推移を検証せず、ローカル座標の読み手との一致だけを確かめる。

| 設定からの tick 差 | 0 | 1 | 2 | 3 | 4 | 5 | 6〜10 | 20 | 40 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| pitch（度、3回とも） | −60 | −50 | −40 | −30 | −20 | −10 | 0 | 0 | 0 |

読み取り直後、別のカスタム個体を `^ ^ ^4` で動かした。`execute at <対象> positioned <移動元>` と `execute … rotated as <対象>` の両方で、その時点の実ピッチ・ヨーから計算する移動量に一致した（誤差0.001ブロック未満）。yaw 30°・pitch −60° では約 `[−1, 3.4641, 1.7321]`、yaw 30°・pitch 0° では約 `[−2, 0, 3.4641]`。明示 `rotated 30 -60` を用いた対照は、全観測 tick で前者の移動量を保った。座標には小数を使い整数の中心寄せを避け、目印自体は移動させていない。

既存ホストの `applyTransform` で pitch −60° を設定し `trackEntityNbt` を動かした防具立ては、全観測 tick で実ピッチ・論理ピッチとも −60° を保ち、ネイティブの上記2種の読み手も同じ移動量になった。40 tick の観測後、その個体へネイティブ `tp … 30 20` を実行すると、同 tick の実ピッチは +20°、`entityRotation` の論理ピッチは −60°。次 tick で実ピッチも −60° に戻った。これは既存補正とネイティブ書き込みを混ぜた合成入力の観測である。

型定義の根拠は固定版 `node_modules/@minecraft/server/index.d.ts` の `Entity.getRotation`（10651行）、`Entity.setRotation`（11033行）、`System.waitTicks`（24108行）。この観測は Script API の処理時点であり、ネイティブ CB・別パックとの全ての実行順を測ったものではない。

## Java の対照

`tick freeze` 中に防具立て・marker・NoAI の豚を召喚し、yaw 30°、pitch −60° を設定した。`tick step` と `time query gametime` の差で 1 tick、さらに39 tickを確定させ、設定直後・1・40 tick 後に `data get … Rotation` が全て `[30.0f, -60.0f]` を返した。BDS の豚と Java の豚は AI 条件が異なるため、豚の通常 AI 全体の互換性はこの対照の検証範囲に含めない。

## コーパスの静的計数

2026-12-03、所有者の非公開 `sample-map` 19 ZIP を読み取り専用で走査した。[集計器](../../../poc/entity-pitch/count_corpus.py)と[集計JSON](../../../poc/entity-pitch/corpus-counts.json)が根拠。抽出は既存 `scripts/dump_commands.py`、母数は115,487行（CB 3,541、関数111,946）。同じ文面が複数箇所にあれば各行を数え、同一行の同じ分類・種類は1回とする。入れ子ZIP、関数の継続行・マクロ行を抽出器と同じ範囲で含む。原文は保存・公開していない。

| 構文 | 防具立て | marker | 豚 | 他の明示種類 | 種類未確定 | 明示の向きに置換 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `^` で始まるローカル座標引数 | 43 | 12 | 0 | 282 | 1,372 | 14 |
| `rotated as` | 0 | 0 | 0 | 1 | 28 | — |
| tp の非ゼロ絶対ピッチ | 0 | 0 | 0 | 0 | 29 | — |
| tp の相対ピッチ（`~` 単独も含む） | 69 | 8 | 0 | 10 | 435 | — |
| tp の絶対ピッチ0 | 5 | 0 | 0 | 4 | 142 | — |
| tp の facing | 0 | 0 | 0 | 0 | 310 | — |

防具立てのローカル座標43行は2本、相対ピッチ付きtp 69行も2本。marker のローカル座標12行は1本、相対ピッチ付きtp 8行は2本。CB/関数別・分類別マップ数はJSONにある。

分類は構文上の参照先を数える。tp は書き込み先、ローカル座標は実行コンテキストの向き、rotated as はその参照先を分類する。明示 `type=` と同一行の `execute as` / `at @s` を追い、絶対ピッチの `rotated`・`facing` で向きが置き換わるものは別欄にする。旧 execute の座標・detect も扱う。タグだけの参照、関数をまたぐ実行者、マクロ展開値は未解決。引用文字列・NBT中のコマンド文字列は対象外。無効パックや到達しない行は除外しない。各分類は重なり得る。この表は実行回数、同じ個体への設定と後刻の読み取りのつながり、実際に壊れる行数を示すものではない。

再現:

```sh
python3 -I scripts/dump_commands.py /private/sample-map | python3 -I poc/entity-pitch/count_corpus.py
python3 -I poc/entity-pitch/test_count_corpus.py
JE2BE_PITCH_RESULTS=/tmp/pitch.json npm run test:servers -- poc/entity-pitch
```

方式の比較とPMの採用決定・後続Issueは [比較・決定記録](../../proposals/entity-pitch.md) に分けている。
