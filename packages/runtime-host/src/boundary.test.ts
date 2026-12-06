import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

// ゲーム内パックの製品コードは、他パッケージの内部パスを相対参照しない（#685）。
// core は公開入口 @je2be/core/host（または @je2be/core/runtime）から使い、Node 専用の bridge には依存しない。
// テスト専用のシナリオ定義は packages/bridge/src/scenario/runtime-host/ に置く。
const dir = new URL("./", import.meta.url);
const productFiles = readdirSync(dir).filter(f => f.endsWith(".ts") && !f.endsWith(".test.ts"));

it("finds the product sources", () => {
  expect(productFiles).toContain("main.ts");
});

it.each(productFiles)("%s imports other packages only through their public entries", file => {
  const text = readFileSync(new URL(file, dir), "utf8");
  const specifiers = [...text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map(m => m[1]!);
  const outside = specifiers.filter(s => s.startsWith("../") || /^@je2be\/(?!core(?:\/host|\/runtime)?$)/.test(s));
  expect(outside).toEqual([]);
});
