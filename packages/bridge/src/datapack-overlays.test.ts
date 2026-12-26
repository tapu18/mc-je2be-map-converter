import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyOverlays, newCollection, type JavaGrammarInstallation, type PackEntries } from "@je2be/converter";
import { overlayPacks } from "./datapack-json-1-20/packs.ts";

/** What Java ran for each form, recorded by `versioned-grammar-datapack-json.servers.test.ts` (#1669). */
const recorded = JSON.parse(readFileSync(new URL("./datapack-json-1-20/java.json", import.meta.url), "utf8")) as Record<string, { overlays: Record<string, number> }>;

// 1.20 to 1.20.2 are not in the catalog yet (#1670), so only what the selection reads is given.
const versions = [["1.20", 3463, 15], ["1.20.1", 3465, 15], ["1.20.2", 3578, 18], ["1.20.4", 3700, 26]] as const;
const grammars = versions.map(([version, dataVersion, packFormat]) => ({ version, dataVersion, packFormat, packMinor: 0 }) as JavaGrammarInstallation);

/** Which copy of the function the converter reads, numbered as in the record, and the reasons it reports. */
function select(id: string, dataVersion: number) {
  const file = `data/${id}/functions/which.mcfunction`;
  const entries: PackEntries = new Map([["", 1], ["over/", 2], ["second/", 3]].map(([directory, value]) => [`${directory}${file}`, Buffer.from(String(value))]));
  const collection = newCollection();
  applyOverlays(id, overlayPacks[id], entries, grammars, dataVersion, collection);
  return { copy: Number(entries.get(file)), reasons: collection.diagnostics.map(diagnostic => diagnostic.reason) };
}

describe("overlays of pack.mcmeta as each Java version selects them (#1681)", () => {
  for (const [version, dataVersion] of versions) {
    it.each(Object.keys(overlayPacks))(`${version}: %s`, id => {
      expect(select(id, dataVersion).copy).toBe(recorded[version]!.overlays[id]);
    });
  }

  it("reports nothing for overlays that Java 1.20.1 ignores", () => {
    expect(Object.keys(overlayPacks).flatMap(id => select(id, 3465).reasons)).toEqual([]);
  });

  it("reports an overlay without formats that Java 1.20.4 skips", () => {
    expect(select("modern_range", 3700).reasons).toEqual(["invalid overlay"]);
  });
});
