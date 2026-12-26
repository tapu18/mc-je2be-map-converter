import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { GRAMMAR_NOT_INSTALLED, missingGrammarGuidance, uninstalledGrammarWarning, VERSION_OUT_OF_RANGE } from "./grammar-guidance.ts";
import { fixedJavaDataVersion, fixedJavaVersion, javaGrammarSources, loadJavaGrammars } from "./java-grammars.ts";

it.each([[3698, "1.20.3"], [3700, "1.20.4"], [4903, "26.2"], [fixedJavaDataVersion, fixedJavaVersion]])("対応済みの DataVersion %s には導入コマンドと版を示す", (dataVersion, version) => {
  const text = missingGrammarGuidance({ dataVersion });
  expect(text).toContain(GRAMMAR_NOT_INSTALLED);
  expect(text).toContain("EULA");
  expect(text).toContain(`npm run setup:converter -- --accept-mojang-eula ${version} `);
  expect(text).not.toContain(VERSION_OUT_OF_RANGE);
});

// 1.20〜1.20.2、1.20.4 と 1.20.5 の間、固定版より新しい版、版が不明
it.each([3463, 3465, 3578, 3800, fixedJavaDataVersion + 1, undefined])("対象外の DataVersion %s には対象範囲を示し、導入を案内しない", (dataVersion) => {
  const text = missingGrammarGuidance({ dataVersion });
  expect(text).toContain(VERSION_OUT_OF_RANGE);
  expect(text).toContain(`1.20.3〜${fixedJavaVersion}`);
  expect(text).not.toContain("setup:converter");
});

it("DataVersion がなければ pack_format の範囲で判別する", () => {
  expect(missingGrammarGuidance({ packFormatRange: { min: [41, 0], max: [41, 0] } })).toMatch(/pack_format 41、Java 1\.20\.5・1\.20\.6.*--accept-mojang-eula 1\.20\.6 /);
  expect(missingGrammarGuidance({ packFormatRange: { min: [26, 0], max: [26, 0] } })).toMatch(/pack_format 26、Java 1\.20\.3・1\.20\.4.*--accept-mojang-eula 1\.20\.4 /);
  for (const format of [15, 18]) {
    expect(missingGrammarGuidance({ packFormatRange: { min: [format, 0], max: [format, 2147483647] } })).toContain(`${VERSION_OUT_OF_RANGE}（pack_format ${format}）`);
  }
});

it("未導入の対応版を列挙し、すべて導入済みなら警告しない", () => {
  const all = javaGrammarSources();
  expect(uninstalledGrammarWarning(all)).toBeUndefined();
  expect(uninstalledGrammarWarning(all.filter(source => source.version !== "1.20.4"))).toMatch(/1 版の文法が未導入.*npm run setup:grammars -- 1\.20\.4 /);
  const empty = mkdtempSync(join(tmpdir(), "grammar-guidance-"));
  try { expect(uninstalledGrammarWarning(loadJavaGrammars(empty))).toContain(`${all.length} 版`); } finally { rmSync(empty, { recursive: true, force: true }); }
});
