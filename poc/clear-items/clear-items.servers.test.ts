// #974: 対応表の全アイテム ID について、BE の clear で消せるかを BDS で確かめる。JE2BE_CLEAR_RECORD=1 で結果を書き直す。
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer, jsonLines, paths } from "@je2be/bridge";
import { MappingLookup, type MappingTables } from "@je2be/core";
import type { Item, Row } from "./probe.ts";

const here = dirname(fileURLToPath(import.meta.url)), file = join(here, "results.json");

it("finds the mapped item IDs that Bedrock's clear cannot remove", async () => {
  const tables = JSON.parse(readFileSync(paths.mappings, "utf8")) as MappingTables;
  const mappings = new MappingLookup(tables);
  const items = new Map<string, Item>();
  for (const {javaId, bedrockId} of tables.items) {
    // As rewriteClear writes it. IDs that several Java items share still have their syntax checked.
    const target = mappings.commandItem(javaId);
    const item = {id: bedrockId, data: mappings.scriptItem(javaId) ? target?.data ?? -1 : -1};
    if (mappings.scriptItem(javaId) || !items.has(bedrockId)) items.set(bedrockId, item);
  }
  const pack = mkdtempSync(join(tmpdir(), "je2be-clear-"));
  try {
    cpSync(join(here, "pack"), pack, {recursive: true});
    await build({entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/*"],
      define: {CLEAR_ITEMS: JSON.stringify([...items.values()].sort((a, b) => a.id < b.id ? -1 : 1))}});
    const bds = await BedrockServer.start({behaviorPacks: [pack]});
    try {
      bds.console("scriptevent probe:clear");
      await bds.waitForLog(line => /CLEAR_(DONE|FAILED)/.test(line), 90_000, "probe");
    } finally { await bds.stop(); }
    const result = {items: items.size, ...jsonLines<{cleared: number}>(bds.log, "CLEAR_DONE")[0], exceptions: jsonLines<Row>(bds.log, "CLEAR_ROW")};
    if (process.env.JE2BE_CLEAR_RECORD) writeFileSync(file, JSON.stringify(result, null, 2) + "\n");
    expect(result).toEqual(JSON.parse(readFileSync(file, "utf8")));
  } finally { rmSync(pack, {recursive: true, force: true}); }
}, 180_000);
