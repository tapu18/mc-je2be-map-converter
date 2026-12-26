// 取得の再試行。npm install の前に動く tools/version-canary.ts も使うため、パッケージに依存させない。

/** 再試行までの待ち時間。サーバーの `Retry-After`（秒か日時）があれば上限の範囲で従う。 */
function retryDelay(attempt: number, retryAfter: string | null): number {
  const backoff = 2000 * 2 ** (attempt - 1);
  if (!retryAfter) return backoff;
  const requested = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
  return Number.isNaN(requested) ? backoff : Math.min(Math.max(requested, backoff), 60_000);
}

/** 429・5xx・通信エラーは一時的な失敗として間隔を空けてやり直す（#1462）。404 などはすぐ失敗させる。本体の受信中の失敗もやり直す。 */
export async function downloadWithRetry(url: string, headers = new Headers(), attempts = 5): Promise<Uint8Array> {
  for (let attempt = 1; ; attempt++) {
    let failure: Error, retryAfter: string | null = null;
    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) });
      if (response.ok) return new Uint8Array(await response.arrayBuffer());
      // GitHub API の回数制限（403）を、ほかの拒否と見分けられるようにする
      const remaining = response.headers.get("x-ratelimit-remaining");
      failure = new Error(`${url}: HTTP ${response.status}${remaining === null ? "" : ` (x-ratelimit-remaining: ${remaining})`}`);
      if (response.status !== 429 && response.status < 500) attempt = attempts;
      retryAfter = response.headers.get("retry-after");
    } catch (error) {
      failure = new Error(`${url}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    if (attempt >= attempts) throw failure;
    const wait = retryDelay(attempt, retryAfter);
    console.warn(`retry ${attempt}/${attempts - 1} in ${wait}ms: ${failure.message}`);
    await new Promise(resolve => setTimeout(resolve, wait));
  }
}
