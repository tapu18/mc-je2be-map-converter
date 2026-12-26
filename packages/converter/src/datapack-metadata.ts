import { comparePackVersions, readPackFormatRange, selectCommandGrammar, type CommandGrammar, type PackVersion } from "@je2be/core";
import type { DatapackCollection } from "./datapack-collection.ts";

export type PackEntries = Map<string, Buffer>;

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
export function applyOverlays(name: string, metadata: unknown, entries: PackEntries, grammars: readonly CommandGrammar[], dataVersion: number | undefined, { diagnostics, omitted }: Pick<DatapackCollection, "diagnostics" | "omitted">): void {
  if (!metadata || typeof metadata !== "object" || !("overlays" in metadata)) return;
  const reject = (reason: string) => {
    omitted.add("overlays");
    diagnostics.push({ pack: name, path: "pack.mcmeta", reason });
  };
  const overlays = metadata.overlays as { entries?: unknown } | undefined;
  const worldGrammar = selectCommandGrammar(grammars, dataVersion === undefined ? {} : { dataVersion });
  const definitions = overlays && Array.isArray(overlays.entries) ? overlays.entries : undefined;
  if (!worldGrammar.ok || !definitions) return reject("overlay selection unavailable");
  const version: [number, number] = [worldGrammar.grammar.packFormat, worldGrammar.grammar.packMinor ?? 0];
  layOverlays(entries, definitions, version, "data", () => reject("invalid overlay"));
}

/** Copy the files below `root` of the overlays that include the version over the pack's own, in order. */
export function layOverlays(entries: PackEntries, definitions: readonly unknown[], version: PackVersion, root: "data" | "assets", invalid: () => void): void {
  for (const definition of definitions) {
    const overlay = readOverlay(definition);
    if (!overlay) { invalid(); continue; }
    if (comparePackVersions(version, overlay.range.min) < 0 || comparePackVersions(version, overlay.range.max) > 0) continue;
    for (const [key, value] of [...entries]) if (key.startsWith(`${overlay.directory}/${root}/`)) entries.set(key.slice(overlay.directory.length + 1), value);
  }
}

function readOverlay(definition: unknown) {
  if (!definition || typeof definition !== "object") return;
  const overlay = definition as Record<string, unknown>;
  const { directory } = overlay;
  const range = readPackFormatRange({ pack: { ...overlay, ...(overlay.formats === undefined ? {} : { supported_formats: overlay.formats }) } });
  if (typeof directory !== "string" || !/^[a-z0-9_.-]+$/.test(directory) || directory === "." || directory === ".." || !range) return;
  return { directory, range };
}
