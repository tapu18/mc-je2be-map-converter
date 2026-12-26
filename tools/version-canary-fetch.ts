// Version canary の detect が使う取得。一時的な失敗は downloadWithRetry がやり直す（#1678）。
import { downloadWithRetry } from "../packages/converter/src/download.ts";

export async function get(url: string): Promise<Buffer> {
  const headers = new Headers({ "User-Agent": "je2be-version-canary", Accept: "application/json" });
  const token = process.env.GITHUB_TOKEN;
  if (token && new URL(url).origin === "https://api.github.com") headers.set("Authorization", `Bearer ${token}`);
  return Buffer.from(await downloadWithRetry(url, headers));
}
