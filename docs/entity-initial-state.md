# エンティティ初期状態の対応台帳（#460）

対象は BE にもある通常の種類。召喚と保存エンティティ再配置の両方が
`packages/core/src/features/entity/initial-state.ts` の対応表・準備関数を使い、
`packages/runtime-host/src/entity-initial-state.ts` の生成オプション・適用関数を使う。
既存個体への `data` は #381 の経路で、初期化専用の対応がそのまま書き込み対応になるわけではない。
Tags・Rotation は #459、Java 専用種類は対象外。Passengers は表示エンティティに乗せた mob 1 体だけを扱い（#1426）、乗客の NBT にもこの表を使う。ほかは #668。

| キー（頻度上位10） | 判定 | 反映方法・理由と制約 |
| --- | --- | --- |
| `Invulnerable` | 未対応 | 既存の mob には `data` で書ける（#892）が、召喚と再配置ではまだ反映しない（#971）。防具立てなどは BE が被ダメージのイベントを出さない。仮想値だけ保存して無敵と見せることはしない。既存個体の差は #381 のシナリオに記録。 |
| `PersistenceRequired` | 反映 | `SpawnEntityOptions.initialPersistence` を生成時に渡す。true / false を区別する。生成後の変更口はない。長期間の自然消滅・全種類での挙動は未確認。 |
| `DeathLootTable` | 未対応 | 戦利品は BE エンティティ定義に属し、個体別に差し替える API がない。既存個体の差は #381 のシナリオに記録。 |
| `Invisible` | 近似 | 防具立てのみ既存の無期限透明化効果と仮想 NBT を使用。元から別の透明化効果がある場合は拒否する。他の種類は理由付きで省略。 |
| `NoGravity` | 反映（防具立て。召喚した落下アイテム・落下ブロック・三叉槍・シュルカーの弾は[別の方法](findings/05-コマンドの意味の違い/964-summon-types.md)） | 生成する初期化パックが `minecraft:armor_stand` の定義を上書きし、重力の有無を切り替える成分グループとイベントを足す。ランタイムはイベントを送り、重力をなくすときは速度を消す（#513）。既存個体への `data` も同じ関数を使う。上書きは固定版 BDS のバニラ定義と成分を一致させており、BE の版上げで作り直しが要る。他の種類は理由付きで省略。 |
| `Marker` | 未対応 | 防具立ての Java Marker フラグに相当する当たり判定変更口がない。Java の `marker` 種類とは別のキー。 |
| `Health` | 近似 | 実際の `minecraft:health.setCurrentValue`。BE の effectiveMin / effectiveMax の範囲に収める。体力コンポーネントがない個体は実行時に失敗を報告。最大体力・ダメージ閾値の版間差があり得るため、変換時にも必ず近似理由を報告する。死亡個体（0以下）の初期化は未対応。 |
| `Silent` | 未対応 | 汎用の個体別発音無効化 setter がない。既存個体の差は #381 のシナリオに記録。 |
| `NoAI` | 反映（歩くモブの一部） | `minecraft:movement` の速さを 0 にし、立っていることを動的プロパティに残す（#1179、#1295）。BE は効果の開始・終了で速さを戻すので、ランタイムが毎 tick 0 に戻す。既存個体への `data` も同じ関数を使う。種類は core の `noAiTypes`（銅ゴーレム・猫・村人・豚・狐・狼など。根拠は `docs/findings/04-Script-API/1295-noai-movement.md`）。ほかの種類は汎用の AI 無効化 setter がなく、種類つきの理由で省略する。 |
| `CustomName` | 反映（静的テキスト） | #381 と同じ正規化・旧版 JSON 解析を使用。nameTag と型付き名前成分の両方を保持。動的 selector / 翻訳 / score 等は省略理由を報告。描画・装飾の差は既存のテキスト変換の制約に従う。 |
| `Age`・`IsBaby` | 反映 | 幼体か成体かを Java に合わせて出し、0 でない `Age` は以後も数える（#1029、[実測記録](findings/37-名前-タグ-火-接地とフラグの仮想-NBT-381/1029-summoned-babies.md)）。オタマジャクシと行商人の `Age` は理由付きで省略する。 |

追加の `active_effects`、`Small`、`ShowArms`、`NoBasePlate`、`CustomNameVisible`、`Pose` は
今回の表では未対応と明記し、省略理由を両経路から報告する。定義固有イベントやリソースの生成は行わない。
保存NBTに含まれる未対応フラグの既定値（0等）は従来どおり省略一覧に数えない。

API の根拠は固定版 `node_modules/@minecraft/server/index.d.ts`（2.11.0）。
setter の不存在は型定義による調査であり、全実装方式の不可能性を実証するものではない。
実測の根拠・照合範囲は [実測記録](findings/05-コマンドの意味の違い/460-entity-initial-state.md)。
満タンの `Health` は設定・警告せず BE の既定に任せる（[実測記録](findings/05-コマンドの意味の違い/665-default-health.md)）。
