## 召喚・復元した marker の名前（#990）

Java 26.3、BDS 1.26.70.3。[シナリオ `datapack/marker-name`](../../../scenarios/datapack/marker-name.json) と [Java の記録](../../../scenarios/datapack/marker-name.java.json)。

色と `extra` のある名前、ただの文字列、空文字列、名前なしの marker を、保存済みと `summon` の両方で用意した。Java では `data … from entity … CustomName` が書いたとおりの成分を返し、空文字列の名前もキーが残る。名前なしではキーがない。`name=` は装飾を除いた文字で選ぶ。BDS でも、保存済み・召喚ともすべて一致した。

固定の文字にできない名前（セレクタなど）は付けずに召喚・再配置し、理由を変換レポートに出す（`packages/converter/src/datapacks.test.ts`、`placed-entities.test.ts` の #990 のテスト）。翻訳キーと `fallback` だけの名前 `{translate:"probe.missing",fallback:"Fallback"}` も固定の文字にならず、BDS では保存済み・召喚とも `CustomName` を読み出せなかった（Java では読める）。

再実行：

```sh
JE2BE_SCENARIO_IDS='["datapack/marker-name"]' npm run test:servers -- packages/bridge/src/scenario/scenarios.servers.test.ts
```
