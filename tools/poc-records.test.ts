import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

// poc/function-tick-cost の記録は compact.ts の形式（各回1行、raw sample は列形式）で保存する（#685）。
// 整形済みの全展開に戻すと1ファイル数百KB〜1.4MB・数万行になり、リポジトリと検索が膨らむ。
const dir = new URL("../poc/function-tick-cost/", import.meta.url);
const files = readdirSync(dir).filter(f => /^results.*\.json$/.test(f));

it("finds the recorded results", () => {
  expect(files).toContain("results.json");
});

it.each(files)("%s keeps one line per run and columnar samples", file => {
  const text = readFileSync(new URL(file, dir), "utf8");
  const record = JSON.parse(text) as {runs: unknown[]};
  expect(text.split("\n")).toHaveLength(record.runs.length + 3);
  expect(text).not.toContain('"samples":[{');
});
