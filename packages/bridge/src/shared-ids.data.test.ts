import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { alsoMatched, sharesId, type MappingTables } from "@je2be/core";
import { paths, repoRoot } from "./paths.ts";

it("lists the block types that BDS takes for another type, as measured (#1477, #1500)", () => {
  const rows = JSON.parse(readFileSync(join(repoRoot, "poc/get-blocks-filter/results.bedrock.json"), "utf8")) as {name: string; id: string; other: string; ifBlock: number}[];
  const {blocks} = JSON.parse(readFileSync(paths.mappings, "utf8")) as MappingTables;
  const converted = new Set(blocks.map(({bedrock}) => bedrock.id));
  const measured = new Map<string, string[]>();
  for (const {name, id, other, ifBlock} of rows) {
    if (name === "pair" && ifBlock) measured.set(`minecraft:${id}`, [...(measured.get(`minecraft:${id}`) ?? []), `minecraft:${other}`]);
  }
  expect(measured.size).toBe(12);
  expect([...converted].filter(sharesId).sort()).toEqual([...measured.keys()].sort());
  for (const [id, others] of measured) expect([...alsoMatched(id)].sort(), id).toEqual(others.filter(other => converted.has(other)).sort());
});
