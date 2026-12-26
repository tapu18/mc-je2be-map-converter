import { comparePackVersions, readPackFormatRange, selectCommandGrammar } from "@je2be/core";
import type { DatapackCollection } from "./datapack-collection.ts";
import type { JavaGrammarInstallation } from "./java-grammars.ts";

export type PackEntries = Map<string, Buffer>;

/** DataVersion of Java 1.20.2: 1.20 and 1.20.1 ignore `overlays` in any form and read only the pack's own files (#1669). */
const FIRST_OVERLAY_DATA_VERSION = 3578;
/** DataVersion of Java 1.20.4, the last version measured to skip an overlay without `formats` (#1669). #1683 looks for the end. */
const LAST_FORMATS_ONLY_DATA_VERSION = 3700;

export function readPackMetadata(entries: PackEntries): unknown {
  try { return JSON.parse(entries.get("pack.mcmeta")?.toString("utf8") ?? ""); } catch { return undefined; }
}

/** Remove the recipes a pack's filter blocks, and report the filter: other resources of lower packs stay. */
export function applyPackFilter(name: string, metadata: unknown, { diagnostics, recipeSources }: DatapackCollection): void {
  if (!metadata || typeof metadata !== "object" || !("filter" in metadata)) return;
  const filter = metadata.filter as { block?: unknown } | null;
  if (!Array.isArray(filter?.block) || !filter.block.length) return;
  diagnostics.push({
    pack: name, path: "pack.mcmeta", reason: "pack filter unsupported",
    error: `遮断ルール ${JSON.stringify(filter.block)}`,
  });
  for (const [id, {file}] of recipeSources) if (filter.block.some(rule => blocksResource(rule, id.split(":")[0]!, file))) recipeSources.delete(id);
}

/** Java removes a lower pack's resource when both patterns of a filter rule find a match; a missing pattern matches all. */
function blocksResource(rule: unknown, namespace: string, path: string): boolean {
  if (!rule || typeof rule !== "object") return false;
  const finds = (pattern: unknown, value: string) => {
    if (pattern === undefined) return true;
    try { return typeof pattern === "string" && new RegExp(pattern).test(value); } catch { return false; }
  };
  return finds("namespace" in rule ? rule.namespace : undefined, namespace) && finds("path" in rule ? rule.path : undefined, path);
}

/** Lay the overlays the world's version selects over the pack's own files. */
export function applyOverlays(name: string, metadata: unknown, entries: PackEntries, grammars: readonly JavaGrammarInstallation[], dataVersion: number | undefined, { diagnostics, omitted }: DatapackCollection): void {
  if (!metadata || typeof metadata !== "object" || !("overlays" in metadata)) return;
  if (dataVersion !== undefined && dataVersion < FIRST_OVERLAY_DATA_VERSION) return;
  const reject = (reason: string) => {
    omitted.add("overlays");
    diagnostics.push({ pack: name, path: "pack.mcmeta", reason });
  };
  const overlays = metadata.overlays as { entries?: unknown } | undefined;
  const worldGrammar = selectCommandGrammar(grammars, dataVersion === undefined ? {} : { dataVersion });
  const definitions = overlays && Array.isArray(overlays.entries) ? overlays.entries : undefined;
  if (!worldGrammar.ok || !definitions) return reject("overlay selection unavailable");
  const version: [number, number] = [worldGrammar.grammar.packFormat, worldGrammar.grammar.packMinor ?? 0];
  for (const definition of definitions) {
    const overlay = readOverlay(definition, dataVersion);
    if (!overlay) { reject("invalid overlay"); continue; }
    if (comparePackVersions(version, overlay.range.min) < 0 || comparePackVersions(version, overlay.range.max) > 0) continue;
    for (const [key, value] of [...entries]) if (key.startsWith(`${overlay.directory}/data/`)) entries.set(key.slice(overlay.directory.length + 1), value);
  }
}

function readOverlay(definition: unknown, dataVersion: number | undefined) {
  if (!definition || typeof definition !== "object") return;
  const overlay = definition as Record<string, unknown>;
  const { directory } = overlay;
  if (overlay.formats === undefined && dataVersion !== undefined && dataVersion <= LAST_FORMATS_ONLY_DATA_VERSION) return;
  const range = readPackFormatRange({ pack: { ...overlay, ...(overlay.formats === undefined ? {} : { supported_formats: overlay.formats }) } });
  if (typeof directory !== "string" || !/^[a-z0-9_.-]+$/.test(directory) || directory === "." || directory === ".." || !range) return;
  return { directory, range };
}
