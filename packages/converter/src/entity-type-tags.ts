import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import AdmZip from "adm-zip";
import { mergeTagDefinitions, resolveRegistryTags, type FunctionTagEntry, type RegistryTagData } from "@je2be/core";
import { fixedJavaDataVersion, fixedJavaVersion, grammarRoot, type JavaGrammarInstallation } from "./java-grammars.ts";
import type { JavaValidationContext } from "./validation-context.ts";

export const entityTypeTagPath = /^data\/([a-z0-9_.-]+)\/tags\/(entity_types?)\/([a-z0-9_./-]*)\.json$/;

export type EntityTypeTagDiagnostic = {pack: string; path: string; reason: string; error?: string};
type Definitions = Record<string, unknown>;

export function readRegistryTag(bytes: Uint8Array, id: string): unknown {
  const tag: unknown = JSON.parse(Buffer.from(bytes).toString("utf8"));
  const validated = new Map<string, FunctionTagEntry[]>();
  mergeTagDefinitions(validated, {[id]: tag});
  return {
    replace: (tag as {replace?: boolean}).replace ?? false,
    values: validated.get(id)!.map(entry => ({...entry, id: namespaced(entry.id)})),
  };
}

function namespaced(value: string): string {
  const match = /^(#?)(?:([a-z0-9_.-]+):|(?=.))([a-z0-9_./-]*)$/.exec(value);
  if (!match) throw new Error(`invalid registry tag entry ${value}`);
  return `${match[1]}${match[2] ?? "minecraft"}:${match[3]}`;
}

/** The vanilla tags and registries of the same installed Java release as the source world. */
export type JavaTagFiles = {version: string; jar: string; registry: string; missing: boolean};
export function javaTagFiles(context: JavaValidationContext, grammar: JavaGrammarInstallation | undefined): JavaTagFiles | undefined {
  const fixed = context.dataVersion === fixedJavaDataVersion || grammar?.dataVersion === fixedJavaDataVersion;
  const servers = dirname(grammarRoot);
  const version = fixed ? fixedJavaVersion : grammar?.version;
  if (!version) return undefined;
  // setup:converter は検証用の servers/java-<版> を作らず、文法と一緒に置いた同じ版の server.jar だけを用意する（#731）。
  const testServer = join(servers, `java-${version}`, "server.jar");
  const jar = grammar?.version === version && !(fixed && existsSync(testServer)) ? join(grammar.serverDirectory, "server.jar") : testServer;
  const registry = fixed ? join(servers, `reports-${version}`, "reports", "registries.json") : join(dirname(grammar!.commandsPath), "registries.json");
  return {version, jar, registry, missing: !existsSync(jar) || !existsSync(registry)};
}

/** Use the vanilla pack from the same installed Java release as the source world. */
export function collectEntityTypeTags(
  context: JavaValidationContext,
  grammar: JavaGrammarInstallation | undefined,
  packs: readonly {name: string; entityTypeTags?: Definitions}[],
  diagnostics: EntityTypeTagDiagnostic[],
): RegistryTagData | undefined {
  const files = javaTagFiles(context, grammar);
  if (!files) return undefined;
  const {version, jar, registry} = files;
  if (files.missing) {
    diagnostics.push({pack: "vanilla", path: "", reason: "entity type tags unavailable", error: `Java ${version}: server.jar or registries.json missing`});
    return undefined;
  }

  const types = JSON.parse(readFileSync(registry, "utf8"))["minecraft:entity_type"].entries as Record<string, unknown>;
  const tags = new Map<string, FunctionTagEntry[]>();
  const sources = new Map<string, string>();
  for (const entry of context.packOrder) {
    const name = "builtin" in entry ? entry.builtin : packs[entry.datapack]!.name;
    const definitions = "builtin" in entry
      ? entry.builtin === "vanilla" ? vanillaDefinitions(jar, version, entityTypeTagPath) : undefined
      : packs[entry.datapack]!.entityTypeTags;
    if (definitions) {
      mergeTagDefinitions(tags, definitions);
      for (const id of Object.keys(definitions)) sources.set(id, name);
    }
  }
  const resolved = resolveRegistryTags(tags, id => Object.hasOwn(types, id), id =>
    diagnostics.push({pack: sources.get(id)!, path: id, reason: "entity type tag cycle"}));
  for (const {id, missing} of resolved.skipped) {
    diagnostics.push({pack: sources.get(id)!, path: id, reason: "entity type tag not loaded", error: missing.join(", ")});
  }
  return {tags: Object.fromEntries(resolved.tags), aliases: boatAliases(Object.keys(types))};
}

function boatAliases(types: string[]): Record<string, string[]> {
  // BDS only exposes boat and chest_boat; the source Java registry determines which variants can match.
  const chestBoats = types.filter(id => /^minecraft:(?:[a-z_]+_chest_boat|bamboo_chest_raft)$/.test(id));
  const boats = types.filter(id => /^minecraft:[a-z_]+_boat$/.test(id) && !id.endsWith("_chest_boat") || id === "minecraft:bamboo_raft");
  return {
    ...(boats.length && {"minecraft:boat": boats}),
    ...(chestBoats.length && {"minecraft:chest_boat": chestBoats}),
  };
}

export function vanillaDefinitions(jar: string, version: string, path: RegExp): Definitions {
  const bundle = new AdmZip(jar);
  const server = bundle.getEntry(`META-INF/versions/${version}/server-${version}.jar`);
  if (!server) throw new Error(`Java ${version}: bundled server JAR missing`);
  const definitions: Definitions = {};
  for (const entry of new AdmZip(server.getData()).getEntries()) {
    if (entry.isDirectory) continue;
    const match = path.exec(entry.entryName);
    if (!match) continue;
    const id = `${match[1]}:${match[3]}`;
    definitions[id] = readRegistryTag(entry.getData(), id);
  }
  return definitions;
}
