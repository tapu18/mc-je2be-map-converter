// scripts/dump_commands.py から起動し、データパックのうち対象の版が読む関数・predicate・進捗を選ぶ（#1641）。
// 規則は変換器の読み込み（applyOverlays、corpusSource）をそのまま使う。
// 標準入力の1行（JSON）が1パック、標準出力の1行がその結果。name は overlays の中も含む元のパス。
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { commandGrammarCandidates, readPackFormatRange, textFormatFor } from "@je2be/core";
import { javaGrammarSources } from "@je2be/converter";
import { applyOverlays, readPackMetadata, type PackEntries } from "../packages/converter/src/datapack-metadata.ts";
import { corpusSource } from "../packages/converter/src/datapack-resources.ts";

export type PackListing = { dataVersion: number | null; mcmeta: string | null; names: string[] };
export type SelectedFile = { source: "fn" | "predicate" | "advancement"; name: string };

// The catalog, not the installed grammars: the counts must not depend on what this checkout has generated.
const releases = javaGrammarSources().map(release => ({ ...release, textFormat: textFormatFor(release.dataVersion) }));

export function selectPackFiles({ dataVersion, mcmeta, names }: PackListing): SelectedFile[] {
  // Each entry holds its own path, so the overlaid map tells where the winning file is.
  const entries: PackEntries = new Map(names.filter(name => !name.endsWith("/")).map(name => [name, Buffer.from(name)]));
  if (mcmeta !== null) entries.set("pack.mcmeta", Buffer.from(mcmeta));
  const metadata = readPackMetadata(entries);
  applyOverlays("", metadata, entries, releases, dataVersion ?? undefined, { diagnostics: [], omitted: new Set() });

  const range = dataVersion === null ? readPackFormatRange(metadata) : undefined;
  const candidates = commandGrammarCandidates(releases, dataVersion !== null ? { dataVersion } : range ? { packFormatRange: range } : {});
  // An unknown version reads either name.
  const directories = candidates.length ? new Set(candidates.map(release => release.functionDirectory)) : new Set(["functions", "function"] as const);
  return [...entries].flatMap(([key, origin]) => {
    for (const directory of directories) {
      const source = corpusSource(key, directory);
      if (source) return [{ source, name: origin.toString() }];
    }
    return [];
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for await (const line of createInterface({ input: process.stdin })) {
    process.stdout.write(`${JSON.stringify(selectPackFiles(JSON.parse(line) as PackListing))}\n`);
  }
}
