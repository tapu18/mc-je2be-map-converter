# #641 `.mcworld` 書き出し時のピーク RSS

Linux 5.15.167.4（WSL2、x86_64）、Intel Core i5-11400、Node v24.13.1 で実測した。各条件で乱数データのファイル 16 個を用意し、従来の `zipSync` と変更後の `writeWorldZip` をそれぞれ独立した Node プロセスで 1 回実行した。入力生成と ZIP 検証は別プロセスで行った。

| 入力合計 | 従来のピーク RSS | ストリーミングのピーク RSS | 従来の開始時からの増分 | ストリーミングの開始時からの増分 |
| ---: | ---: | ---: | ---: | ---: |
| 8 MiB | 127.1 MiB | 104.4 MiB | 41.3 MiB | 24.8 MiB |
| 64 MiB | 319.7 MiB | 118.0 MiB | 233.2 MiB | 31.6 MiB |
| 128 MiB | 505.8 MiB | 122.0 MiB | 428.3 MiB | 43.2 MiB |

入力の総量を 16 倍にしたとき、ピーク RSS は従来方式で約 379 MiB、ストリーミング方式で約 18 MiB 増えた。6 個の出力すべてに対して `unzip -tq` が成功した。別途、`packages/converter/src/convert-output.test.ts` で AdmZip によるエントリ順、複数チャンクにまたがる内容、空ファイル、CRC32 の一致を確認した。

## 再現手順

変更後のリポジトリルートで実行する。`process.resourceUsage().maxRSS` の単位は KiB。Node の起動からの最大値を、圧縮の直前と終了後に取得する。

```bash
set -e
bench_dir=$(mktemp -d)
trap 'rm -rf "$bench_dir"' EXIT
for mib in 8 64 128; do
  mkdir "$bench_dir/world"
  node --input-type=module - "$bench_dir/world" "$mib" <<'NODE'
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const [world, mib] = process.argv.slice(2);
for (let i = 0; i < 16; i++) {
  writeFileSync(join(world, `file-${i}`), randomBytes(Number(mib) * 1024 ** 2 / 16));
}
NODE
  for mode in old streaming; do
    node --input-type=module - "$mode" "$bench_dir/world" "$bench_dir/$mode.mcworld" "$mib" <<'NODE'
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { zipSync } from "fflate";
import { writeWorldZip } from "./packages/converter/src/zip.ts";
const [mode, world, output, mib] = process.argv.slice(2);
const before = process.resourceUsage().maxRSS;
if (mode === "old") {
  const files = Object.create(null);
  for (const name of readdirSync(world).sort()) files[name] = readFileSync(join(world, name));
  writeFileSync(output, zipSync(files), { flag: "wx" });
} else {
  writeWorldZip(world, output);
}
const peak = process.resourceUsage().maxRSS;
console.log({ mib, mode, beforeKiB: before, peakKiB: peak, increaseKiB: peak - before });
NODE
    unzip -tq "$bench_dir/$mode.mcworld"
  done
  rm -r "$bench_dir/world" "$bench_dir/"*.mcworld
done
```
