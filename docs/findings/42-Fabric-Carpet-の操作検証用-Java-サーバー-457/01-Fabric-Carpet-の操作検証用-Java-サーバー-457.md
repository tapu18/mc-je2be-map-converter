## Fabric + Carpet の操作検証用 Java サーバー（#457）

- Java 26.3 用の Fabric 起動 jar 内の `install.properties` とマニフェストで Loader 0.20.1、Installer 1.1.2 を確認した。初回起動が取得した Loader jar は公式 Maven 配布物と SHA-256 が一致し、jar 内の `LICENSE_fabric-loader` は Apache-2.0 だった。[Fabric 起動 jar](https://meta.fabricmc.net/v2/versions/loader/26.3/0.20.1/1.1.2/server/jar)、[Fabric Loader 0.20.1 リリース](https://github.com/FabricMC/fabric-loader/releases/tag/0.20.1)、[Loader 0.20.1 のライセンス](https://github.com/FabricMC/fabric-loader/blob/0.20.1/LICENSE)
- Carpet のリリースアセット `fabric-carpet-26.3+v260915.jar` は、jar 内の `fabric.mod.json` と `LICENSE_fabric-carpet` の両方が MIT を示した。取得した jar の SHA-256 は GitHub のアセットと一致した。[Carpet v26.3 リリース](https://github.com/gnembon/fabric-carpet/releases/tag/v26.3)
- 偽プレイヤーにダイヤモンドを5個与え、`clear` で2個取り除いた。`save-all flush` 後の `players/data/<UUID>.dat` を `dump()` で読み、個数5と3を照合した。移動先からの右クリックでレバーがオンになった。[偽プレイヤーの実機テスト](../../../packages/bridge/src/carpet-player.servers.test.ts)
