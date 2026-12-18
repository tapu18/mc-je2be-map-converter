import AdmZip from "adm-zip";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { grammarRoot } from "./java-grammars.ts";

/** The fixed Java version's recipes and item tags by path (`stick`, `planks`), read from the server.jar the setup installed. */
export interface VanillaRecipes {
  recipes: ReadonlyMap<string, unknown>;
  itemTags: ReadonlyMap<string, readonly string[]>;
}

/** Copies left by setup:converter (grammars) and setup:servers. Neither is committed: the data belongs to Mojang. */
function serverJars(): string[] {
  const root = join(grammarRoot, "..", "..");
  const { version } = (JSON.parse(readFileSync(join(root, "tools", "servers.json"), "utf8")) as { java: { version: string } }).java;
  return [join(root, "servers", `java-${version}`, "server.jar"), join(grammarRoot, version, "server", "server.jar")];
}

let loaded: VanillaRecipes | undefined;

/** Undefined when no server.jar is installed. */
export function loadVanillaRecipes(jars = serverJars()): VanillaRecipes | undefined {
  if (loaded) return loaded;
  const jar = jars.find(existsSync);
  if (!jar) return undefined;
  const inner = new AdmZip(jar).getEntries().find(entry => /^META-INF\/versions\/[^/]+\/[^/]+\.jar$/.test(entry.entryName));
  if (!inner) throw new Error(`no bundled server jar: ${jar}`);
  const recipes = new Map<string, unknown>(), itemTags = new Map<string, string[]>();
  for (const entry of new AdmZip(inner.getData()).getEntries()) {
    const match = /^data\/minecraft\/(recipe|tags\/item)\/(.+)\.json$/.exec(entry.entryName);
    if (!match) continue;
    const value = JSON.parse(entry.getData().toString("utf8")) as unknown;
    if (match[1] === "recipe") recipes.set(match[2]!, value);
    else itemTags.set(match[2]!, (value as { values: (string | { id: string })[] }).values.map(one => typeof one === "string" ? one : one.id));
  }
  return loaded = { recipes, itemTags };
}
