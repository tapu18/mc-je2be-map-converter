// The parts of an old banner tag against what Java and Chunker made of it in poc/item-frame/results.banner.json (#1468).
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { bedrockPatterns, legacyBannerTag, nbtToPlain, parseSnbt, type NbtCompound, type NbtTag } from "@je2be/core";

it("has the patterns that Java and Chunker give for every old code (#1468)", () => {
  const { java, chunker } = JSON.parse(readFileSync(new URL("../../../poc/item-frame/results.banner.json", import.meta.url), "utf8")) as {
    java: Record<string, Record<string, unknown>>; chunker: Record<string, { Patterns: { Color: number; Pattern: string }[] }>;
  };
  const patterns = chunker["all patterns"]!.Patterns, old = patterns.map(({ Color, Pattern }) => `{Color:${15 - Color},Pattern:"${Pattern}"}`);
  const [[key, value]] = legacyBannerTag("white_banner", parseSnbt(`{BlockEntityTag:{Patterns:[${old.join()}]}}`) as NbtCompound)!.components as [[string, NbtTag]];
  expect(patterns).toHaveLength(41);
  expect({ [key]: nbtToPlain(value) }).toEqual(java["all patterns"]);
  expect(nbtToPlain(bedrockPatterns(value))).toEqual(patterns);
});
