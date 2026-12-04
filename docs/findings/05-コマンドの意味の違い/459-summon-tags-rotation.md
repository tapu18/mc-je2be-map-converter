# summon の Tags・Rotation（#459）

Java 26.3 / BDS 1.26.66.1、固定 `@minecraft/server` 2.12.0-beta.1.26.66-stable で実測。
根拠は `scenarios/convert/summon-nbt.json` と実サーバーで記録した `.java.json`、
`packages/bridge/src/scenario/scenarios.servers.test.ts`。2026-12-04 に独立したワールドで3回実行し、
毎回 Java の正解と BE の必須8観測が既知差分・比較不能なしで一致した。

## 実測したこと

- 同じ座標の既存防具立てを残したまま2体を連続召喚しても、それぞれの Tags が混ざらない。
  BE summon の前後のエンティティID集合の差から、対応する種類の新個体を1体だけ特定し、直接 `addTag` する。
  既存個体のタグと向きは変化しなかった。重複タグは集合として扱い、日本語のタグも一致した。
- チェーン全体を書き込み可能な段階へ移す #370 の経路で、召喚の次の命令からタグを選択できた。
  関数内の summon と、その直後の関数内・呼び出し元のタグ参照も一致した。
- 成功した召喚の `execute store result` は1だった。絶対・相対・ローカル座標の召喚位置が一致した。
- Rotation のヨー90・-45・180・270、ピッチ-30・20を照合した。
  ピッチを含む同tickのローカル座標移動と40 tick後の向きが一致した。
  防具立ては `applyTransform` の既存ピッチ保持（#427）を使用する。

## 照合範囲

実機で照合した種類は防具立て。全エンティティのAI・物理・特殊な生成挙動は比較していない。
Tags と Rotation 以外の初期NBTは省略し、コマンドブロックと関数の変換レポートにキー名を出す。
Java専用の種類・BE summon に渡せない種類はこの経路の対象外。
marker は既存の専用経路を維持する。Passengers の再帰召喚は行わない。
空・256文字以上のタグ、文字列以外のTags、2つの有限数値でないRotationはこの経路で受理しない。

再現:

```sh
npm run check
JE2BE_SCENARIO_IDS='["convert/summon-nbt"]' npx vitest run --config vitest.servers.config.ts packages/bridge/src/scenario/scenarios.servers.test.ts
```

## 非公開コーパスの静的な対応判定

配布マップ19本を原本から読み取り専用で再集計し、#357 と同じNBT付き3,296行・16本を得た。
`tools/summon-nbt-corpus.ts` の `tagsRotationSupport` は次の内訳になった。
これは実機による各行の動作確認ではなく、現在のパーサと実装による静的な分類である。

| 分類 | 行 | 作品数 |
| --- | ---: | ---: |
| Tags・Rotationだけで全キーを扱える | 31 | 1 |
| Tags・Rotation経路に入るが、他のキーをレポートして省略 | 841 | 13 |
| Java専用の種類で今回の経路から除外（markerの既存経路を含む） | 2,243 | 15 |
| BE summon未対応の種類または受理しない値で除外 | 181 | 12 |

今回の経路から外れるのは合計2,424行。経路に入る872行のうち841行にも未対応キーが残るため、
完全再現行数として872行とは数えない。作品数は分類間で重複する。
マクロ3,630行、版で解釈が異なる90行、文法なし5行、構文エラー2,373行は元の集計の対象外。

再集計は `docs/research/summon-nbt.md` の原本スキャン手順の後、
`node tools/summon-nbt-corpus.ts <非公開commands.jsonl> --json` で再現する。
原本文面・作品名・非公開JSONLはリポジトリにもGitHubにも載せない。
