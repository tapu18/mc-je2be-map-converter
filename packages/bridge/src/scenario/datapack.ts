import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { readSnbtCompound, StringReader, writeNbt } from "@je2be/core";
import { JavaServer, type JavaStartOptions } from "../java.ts";
import type { ScenarioDatapack } from "./types.ts";

const PACK = "je2be-scenario";
const READY = "je2be_scenario:reload_ready";

/** The scenario's function file in a saved world. The directory name depends on the Java version. */
export const scenarioFunctionPath = (world: string, id: string, functionDirectory: ScenarioJavaVersion["functionDirectory"] = "function"): string =>
  resourcePath(join(world, "datapacks", PACK), id, functionDirectory, ".mcfunction");

function resourcePath(root: string, id: string, directory: string, extension: string): string {
  const [, namespace, path] = /^([a-z0-9_.-]+):([a-z0-9_./-]*)$/.exec(id) ?? [];
  // パスの最後の部分は空でもよい（`t:` は function/.mcfunction、#1637）。
  if (!namespace || path === undefined || [namespace, ...path.split("/").slice(0, -1)].some((part) => part === "") || [namespace, ...path.split("/")].some((part) => part === "." || part === "..")) {
    throw new Error(`Invalid datapack resource ID: ${id}`);
  }
  return join(root, "data", namespace, directory, path + extension);
}

function write(path: string, body: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
}

export interface ScenarioJavaVersion { runtime: NonNullable<JavaStartOptions["runtime"]>; packFormat: number; packMinor: number; functionDirectory: "function" | "functions";
  /** vanilla のほかに有効にする組み込みのパック */
  enabledPacks?: string[];
}

export async function startScenarioJava(datapack?: ScenarioDatapack, version?: ScenarioJavaVersion, start = JavaServer.start): Promise<JavaServer> {
  const builtin = ["vanilla", ...(version?.enabledPacks ?? [])];
  const options: JavaStartOptions = { enableCommandBlock: true, ...(version ? { runtime: version.runtime } : {}), ...(builtin.length > 1 ? { initialEnabledPacks: builtin } : {}) };
  if (!datapack) return start(options);
  // 有効な空パックを置いて起動する。関数とタグは setup 後に追加する。
  const work = mkdtempSync(join(tmpdir(), "je2be-scenario-"));
  const pack = join(work, PACK);
  try {
    write(join(pack, "pack.mcmeta"), JSON.stringify({
      pack: version && version.packFormat <= 81 ? { description: "je2be scenario", pack_format: version.packFormat } : version ? { description: "je2be scenario", min_format: [version.packFormat, version.packMinor], max_format: [version.packFormat, version.packMinor] } : { description: "je2be scenario", min_format: 121, max_format: 121 },
    }));
    return await start({ ...options, datapacks: [pack], initialEnabledPacks: [...builtin, `file/${PACK}`] });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export async function loadScenarioDatapack(java: JavaServer, datapack: ScenarioDatapack, log: string[], version?: ScenarioJavaVersion): Promise<void> {
  const root = join(java.worldDirectory, "datapacks", PACK);
  for (const [id, lines] of Object.entries(datapack.functions)) {
    if (id === READY || !Array.isArray(lines) || lines.some((line) => typeof line !== "string" || /[\r\n]/.test(line))) {
      throw new Error(`Invalid scenario function: ${id}`);
    }
    write(resourcePath(root, id, version?.functionDirectory ?? "function", ".mcfunction"), lines.join("\n") + "\n");
  }
  for (const [id, tag] of Object.entries(datapack.functionTags ?? {})) {
    write(resourcePath(root, id, `tags/${version?.functionDirectory ?? "function"}`, ".json"), JSON.stringify(tag));
  }
  for (const [id, tag] of Object.entries(datapack.entityTypeTags ?? {})) {
    write(resourcePath(root, id, version?.functionDirectory === "functions" ? "tags/entity_types" : "tags/entity_type", ".json"), JSON.stringify(tag));
  }
  for (const [id, tag] of Object.entries(datapack.blockTags ?? {})) {
    write(resourcePath(root, id, version?.functionDirectory === "functions" ? "tags/blocks" : "tags/block", ".json"), JSON.stringify(tag));
  }
  for (const [id, predicate] of Object.entries(datapack.predicates ?? {})) {
    write(resourcePath(root, id, version?.functionDirectory === "functions" ? "predicates" : "predicate", ".json"), JSON.stringify(predicate));
  }
  for (const [id, table] of Object.entries(datapack.lootTables ?? {})) {
    write(resourcePath(root, id, version?.functionDirectory === "functions" ? "loot_tables" : "loot_table", ".json"), JSON.stringify(table));
  }
  for (const [id, advancement] of Object.entries(datapack.advancements ?? {})) {
    write(resourcePath(root, id, version?.functionDirectory === "functions" ? "advancements" : "advancement", ".json"), JSON.stringify(advancement));
  }
  for (const [id, recipe] of Object.entries(datapack.recipes ?? {})) {
    write(resourcePath(root, id, version?.functionDirectory === "functions" ? "recipes" : "recipe", ".json"), JSON.stringify(recipe));
  }
  for (const [id, template] of Object.entries(datapack.structures ?? {})) {
    const reader = new StringReader(template);
    const tag = readSnbtCompound(reader);
    reader.skipWhitespace();
    if (reader.canRead()) throw new Error(`Invalid scenario structure: ${id}`);
    const directory = version?.functionDirectory === "functions" ? "structures" : "structure";
    write(resourcePath(root, id, directory, ".nbt"), gzipSync(writeNbt({name: "", tag}, "java")));
  }
  write(resourcePath(root, READY, version?.functionDirectory ?? "function", ".mcfunction"), "return 1\n");

  const from = java.log.length;
  const reload = await java.exec("reload");
  log.push(`> reload\n${reload}`);
  // reload は非同期。新しい関数が実行できるまで actions に進まない。
  const deadline = Date.now() + 30_000;
  for (;;) {
    const ready = await java.exec(`function ${READY}`);
    const failed = java.log.slice(from).findIndex((line) => /\/ERROR\]|Failed to (load|parse|read)|Missing references/.test(line));
    if (failed >= 0) {
      // 失敗した行と構文は、エラー行に続く例外の行に出る（#1007）。続きの行が届くまで少し待つ。
      await new Promise((resolve) => setTimeout(resolve, 200));
      throw new Error(`Java scenario datapack failed to load:\n${java.log.slice(from + failed).join("\n")}`);
    }
    if (ready.includes(READY) && ready.startsWith("Running function")) return;
    if (Date.now() >= deadline) {
      throw new Error(`Java scenario datapack reload did not finish: ${reload}\n${ready}\n${java.log.slice(from).join("\n")}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
