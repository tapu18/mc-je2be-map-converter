# scoreboard.dat の保存済みチーム（#642）

`sample-map/` のうち `scoreboard.dat` を持つ配布ワールドを `readTeams`（`packages/core/src/java/world.ts`）で読んだ。6作品に計10チームが保存されていた。ほかの作品の `data.Teams` は、ないか空だった。

| 作品 | DataVersion | チーム数 | メンバー数 | 保存されていた主な設定 |
| --- | --- | --- | --- | --- |
| 27_island | 3700 | 3 | 0 / 0 / 0 | 全項目（味方への攻撃、色、衝突、名札など） |
| ONLY-UP | 4903 | 1 | 0 | 色だけ |
| エンドレス・コア | 4671 | 3 | 1 / 0 / 0 | 接頭辞、死亡メッセージ、味方への攻撃（1チーム） |
| 古き信仰者の遺跡 | 5023 | 1 | 2 | 味方への攻撃、衝突 |
| 競MOB | 4189 | 1 | 6 | 味方への攻撃、衝突、名札など（色はない） |
| 勇者と魔王 | 3953 | 1 | 24 | 味方への攻撃、衝突、名札など（色はない） |

- 味方への攻撃のキーは `AllowFriendlyFire`（byte）で、`FriendlyFire` ではない。
- 接頭辞・接尾辞・表示名は、DataVersion 4189 以前の作品では JSON 文字列、4671 以降の作品では NBT で保存されていた。
- Java 26.3 で `team add` の後に `friendlyFire`・`color`・`prefix` だけを変えて保存すると、この3項目（とメンバー）だけが読み取れた。変えていない設定は保存されない。根拠は [変換レポートの実サーバーテスト](../../../packages/bridge/src/convert-report.servers.test.ts)。
