# Java のネザーチャンクの読み込みとセレクタ（#861）

Java 26.3 / Carpet の新規ワールドで tick を止め、試験プレイヤーを参加させた状態で、ネザーに `forceload add 0 0 31 31` を実行した。直後の `execute in minecraft:the_nether if loaded 10 80 10` は `Test failed` を返した。ネザーの `10.5 80.5 10.5` にタグ付きのマーカーを召喚すると `Summoned new Marker` が返った。この時点で、同じチャンクから `dx=0` を指定したセレクタを実行するとマーカーは見つからなかった。336 ms 後に `if loaded` が成功し、同じセレクタは再召喚なしでマーカーを 1 体見つけた。[Issue #861 の再現手順と実測](https://github.com/tapu18/mc-je2be-map-converter/issues/861)

[PR #851 の初回 CI](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/48855596951/job/150232487923) と [PR #864 の CI](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/48881434318/job/150323854522) では、`datapack/selector-volume` の Java 照合が Vitest の再試行まで失敗した。召喚成功後のスコアは `nether=0`、`global=1`、`remote_self=1` だった。
