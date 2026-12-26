import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { lenientJsonText, readJsonText, StringReader, toRawText, type NbtTag } from "@je2be/core";
import { lenientTexts } from "./lenient-text-1-20/cases.ts";

type Reading = { argument: string | null; name: string | null };
const recorded = JSON.parse(readFileSync(new URL("./lenient-text-1-20/java.json", import.meta.url), "utf8")) as Record<string, Record<string, Reading>>;
const old = recorded["1.20.2"]!, strict = recorded["1.20.4"]!;

/** Cases whose reading differs from the record, and why that is left. */
const DIFFERENT: Record<string, string> = {
  '{"text":"a","color":"#1234567"}': "Java keeps the digits above 24 bits, which no color has",
  '{"text":"a","color":"#-1"}': "as above",
  '{"text":"a","color":True}': "JSON.parse does not read words in capitals, so the line is reported",
  '{"text":"a","bold":TRUE}': "as above",
  '{"nbt":"a[","entity":"@s"}': "the path is read later",
  // Bedrock has no hover. Only the texts in it are read.
  ...Object.fromEntries(lenientTexts.filter(text => /"show_(item|entity)"/.test(text)).map(text => [text, "hover"])),
};

it("reads the JSON texts as Java 1.20.2 does (#1667)", () => {
  expect(Object.keys(old)).toHaveLength(lenientTexts.length);
  const read = (text: string) => lenientJsonText(text)?.value ?? null;
  const compared = lenientTexts.filter(text => !DIFFERENT[text]);
  expect(Object.fromEntries(compared.map(text => [text, read(text)])))
    .toEqual(Object.fromEntries(compared.map(text => [text, JSON.parse(old[text]!.argument ?? "null")])));
});

const shown = (text: string, version: string): unknown => {
  const reader = new StringReader(text);
  let tag: NbtTag;
  try { tag = readJsonText(reader, version); } catch { return null; }
  if (reader.canRead()) return null;
  const { rawtext, issues } = toRawText(tag, { selector: value => ({ ok: true, value }) });
  // Bedrock drops what a click or a hover does.
  return { rawtext, unsupported: issues.filter(({ severity }) => severity === "unsupported") };
};

it("shows them on Bedrock as the text that Java 1.20.2 made of them", () => {
  for (const text of lenientTexts.filter(text => !DIFFERENT[text])) {
    const { argument } = old[text]!;
    expect(shown(text, "1.20.2"), text).toEqual(argument === null ? null : shown(argument, "1.20.4"));
  }
});

it("changes only the texts that Java 1.20.4 rejects or reads differently", () => {
  const meaning = (text: string | null) => text === null ? null : JSON.stringify(shown(text, "1.20.4"));
  for (const text of lenientTexts.filter(text => !DIFFERENT[text])) {
    const read = lenientJsonText(text);
    if (!read || read.changed) continue;
    expect(meaning(strict[text]!.argument), text).toBe(meaning(old[text]!.argument));
  }
  // The later releases read a text as before.
  expect(readJsonText(new StringReader('{"text":"a","bold":1}'), "1.20.3")).toEqual(readJsonText(new StringReader('{"text":"a","bold":1}')));
});
