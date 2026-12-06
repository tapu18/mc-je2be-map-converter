// 実サーバーテストの setupFiles。Vitest のタイムアウトはテスト関数を止めないため、打ち切られたテストの
// JavaServer / BedrockServer（子プロセスと .je2be.lock）が残り、再試行や後続のテストがロック衝突で失敗する（#716）。
// 失敗したテストで取得したまま残ったロックを、次のテストの前に回収する。
import { afterAll, afterEach, beforeEach } from "vitest";
import { reclaimDirLocks, setDirLockScope } from "./resources.ts";

const FILE_SCOPE = Symbol("file");
setDirLockScope(FILE_SCOPE);

async function reclaim(scope: unknown, where: string): Promise<void> {
  const files = await reclaimDirLocks(scope);
  if (files.length) console.warn(`${where} で残ったサーバーを停止し、ロックを回収しました: ${files.join(", ")}`);
}

beforeEach(({ task, onTestFailed }) => {
  setDirLockScope(task);
  // onTestFailed は afterEach と onTestFinished の後に呼ばれる。テスト側の停止処理を先に済ませる。
  // 成功したテストのサーバーは、後続のテストが使う可能性があるため回収しない。
  onTestFailed(() => reclaim(task, `失敗したテスト「${task.name}」`));
});

afterEach(() => {
  setDirLockScope(FILE_SCOPE);
});

afterAll(async () => {
  // ファイルの終わりでは、beforeAll などで起動して止まっていないサーバーもすべて回収する
  await reclaim(undefined, "テストファイルの終了時");
});
