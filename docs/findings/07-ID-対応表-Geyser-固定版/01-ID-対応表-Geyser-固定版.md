## ID 対応表（Geyser 固定版）

| 事実 | 根拠 |
| --- | --- |
| Geyser mappings `e9271c0`（BE 1.26.60 向け）の対応を使い、BDS 1.26.63.1 上で石・レンガ、丸太3軸、乾いたスラブ3種、乾いた直線階段4方向×上下の計16状態を `setblock` で配置でき、表が明示する型・状態を読み戻せた。JE との挙動等価性、水没レイヤー、全状態の互換性はこの測定の対象外 | `packages/bridge/src/mappings.servers.test.ts` の `places and reads back ...`。2026-11-15、3回連続成功（#56） |
| 同表の `minecraft:stone` の状態指定は空だが、BDS 1.26.63.1 で `setblock ... minecraft:stone []` として配置して Script API で読むと `stone_type: "stone"` が補われる。表の明示状態と、サーバーで補われる既定状態を区別する必要がある | 同テストの stone の読み戻し検査、3回連続成功 |
| 固定版の Geyser 対応表では、BE の鉄扉の状態（`door_hinge_bit`、`minecraft:cardinal_direction`、`open_bit`、`upper_block_bit`）に Java の `powered=false` と `powered=true` の2状態が当たる。BE の状態から Java の `powered` は決まらない。床レバーの `lever_direction=up_north_south` では、`open_bit=true` に Java の `facing=north,powered=true` と `facing=south,powered=false` が当たる。BE の状態だけでは向きも電源も決まらず、向きを Java と同じと仮定したときだけ電源が決まる | `servers/mappings/mappings.json` の行と、`packages/bridge/src/representative-map/block-states.servers.test.ts`（BDS 1.26.66.1、2026-12-05、3回連続成功、#508） |
| BDS 1.26.66.1 では、`setblock` で鉄扉の下半分（`upper_block_bit=false`）を置くと上半分も置かれる。続けて同じ状態の上半分を `setblock` すると、変化がなく `successCount` 0 になる | 同テスト（#508） |
