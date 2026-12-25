import { existsSync, globSync } from "node:fs";
import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";
import { paths } from "./packages/bridge/src/paths.ts";

// 生成データを使う Node テストは、データがない開発環境でも通常のテストを実行できる。
const hasData = existsSync(paths.commandsReport);
if (!hasData) {
  const count = [...globSync("packages/*/src/**/*.data.test.ts")].length;
  const message = `生成データがないため ${count} 件のデータテストファイルをスキップします。npm run setup:servers を実行してください。`;
  if (process.env.JE2BE_REQUIRE_TEST_DATA === "1") throw new Error(message);
  console.warn(message);
}

export default defineConfig({
  test: {
    include: ["packages/*/src/**/*.test.ts", "tools/**/*.test.ts"],
    exclude: ["**/*.servers.test.ts", "**/node_modules/**", ...(!hasData ? ["**/*.data.test.ts"] : [])],
    // 手元では複数の worker の check や実サーバーが同時に動き、単独なら数秒のテストが既定の 5 秒を超える（#1496）。
    // 時間切れは止まったテストを見つけるためのものなので、負荷で延びる分の余裕を取る。個別の上限はこれより長いときだけ書く。
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // check が 2 本重なっても手元（論理 CPU 12、メモリ 8 GB）に収まる数にする。既定の 11 では 2 本でメモリが尽きた。
    // 全体の時間は runner.test.ts 1 ファイルが決めるので、減らしてもほぼ延びない。CI（4 vCPU）では既定と同じ 3 になる。
    maxWorkers: Math.max(1, Math.min(4, availableParallelism() - 1)),
  },
});
