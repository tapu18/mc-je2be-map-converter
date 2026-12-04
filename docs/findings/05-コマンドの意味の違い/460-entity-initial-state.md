# 召喚と保存個体の共通初期状態（#460）

Java 26.3 / BDS 1.26.66.1、製品パックの固定 `@minecraft/server` 2.11.0 で実測。
根拠は `scenarios/datapack/entity-initial-state.json` と実サーバー記録の `.java.json`、
`packages/runtime-host/src/entity-initial-state.servers.test.ts`。

## 実測

- 保存された防具立てとランタイムで召喚した防具立てで、静的な金色の名前の型付き成分が一致した。
  名前は #381 と同じ正規化で保管し、実表示は nameTag に適用する。
- 両経路の Invisible は仮想 NBT で1を返し、40 tick後にも1だった。
  専用テストで BDS の実透明化効果も確認し、BDS再起動後も残った。
- 両経路の実体力は4。Java の実サーバーが保存した Health と BDS の health component の値を比較した。
  BDS再起動後も4で、保存個体と召喚個体の双方が残った。
- 調査の初回に Health=8 を防具立てへ設定すると、BDS の `setCurrentValue(8)` が
  `ArgumentOutOfBoundsError`（許容範囲 `[0, 6]`）を返した。
  Java は同じ召喚で Health=8 を保持した。BE の最大体力を Java と同じと仮定できない。
  実装は native attribute の effectiveMin / effectiveMax の範囲に収め、変換レポートに近似理由を出す。
- 既存の `convert/summon-nbt` は必須8観測が完全一致。
  既存の `packages/bridge/src/placed-entities.servers.test.ts` も成功した。

## 範囲

新規シナリオの必須6観測に差分はなく、knownDiffs は不要。
体力の最大値差は完全再現と数えず、[キー別台帳](../../entity-initial-state.md)で近似とする。
生成時の initialPersistence オプションは両経路で共有し、試験した個体は再起動後にも残ったが、
名前のある防具立ての存続だけでは自然消滅の抑止を独立に実証できない。
長期間の自然消滅、他の全種類、クライアント描画は今回の照合範囲に含めない。

再現:

```sh
npm run check
JE2BE_SCENARIO_IDS='["datapack/entity-initial-state"]' npx vitest run --config vitest.servers.config.ts packages/bridge/src/scenario/scenarios.servers.test.ts packages/runtime-host/src/entity-initial-state.servers.test.ts
```
