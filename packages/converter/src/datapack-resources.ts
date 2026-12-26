import { mergeFunctionTags, predicateProblems, readAdvancementDefinition, readLootTable, readPredicate, testsComponents, type AdvancementDefinition } from "@je2be/core";
import type { PackReader } from "./datapack-collection.ts";
import { approximationReason, type Diagnostic } from "./datapack-diagnostics.ts";
import { blockTagPath } from "./block-tags.ts";
import { compileFunction } from "./datapack-functions.ts";
import { entityTypeTagPath, readRegistryTag } from "./entity-type-tags.ts";
import { templatePath } from "./template-structures.ts";

function parseJson(bytes: Buffer): unknown {
  try { return JSON.parse(bytes.toString("utf8")); } catch { return undefined; }
}

type ResourceFile = { key: string; namespace: string; id: string; bytes: Buffer };
type ResourceKind = {
  /** Captures the namespace, the directory and the resource path. */
  pattern: RegExp;
  /** The directory before Java 1.21 and from it on. A pack's other one is not read. */
  directories: [legacy: string, current: string];
  /** Where the directory lies, for the report. */
  parent?: string;
  /** Without the mappings, recipes are left out like any other unread resource. */
  needsRewrite?: true;
  read(reader: PackReader, file: ResourceFile): void;
};

/** Java also reads a file that is only an extension: `functions/.mcfunction` is the function `<namespace>:` (#1637). */
const resourceKinds: ResourceKind[] = [
  { pattern: /^data\/([a-z0-9_.-]+)\/(recipes?)\/([a-z0-9_./-]*)\.json$/, directories: ["recipes", "recipe"], needsRewrite: true, read: readRecipe },
  { pattern: entityTypeTagPath, directories: ["entity_types", "entity_type"], parent: "tags/", read: readEntityTypes },
  { pattern: blockTagPath, directories: ["blocks", "block"], parent: "tags/", read: readBlockTag },
  { pattern: /^data\/([a-z0-9_.-]+)\/(predicates?)\/([a-z0-9_./-]*)\.json$/, directories: ["predicates", "predicate"], read: readPredicateFile },
  { pattern: /^data\/([a-z0-9_.-]+)\/(loot_tables?)\/([a-z0-9_./-]*)\.json$/, directories: ["loot_tables", "loot_table"], read: readLootTableFile },
  { pattern: /^data\/([a-z0-9_.-]+)\/(advancements?)\/([a-z0-9_./-]*)\.json$/, directories: ["advancements", "advancement"], read: readAdvancement },
];

/** Read one file of a pack. Resources that are not converted are named in the report by directory. */
export function readPackFile(reader: PackReader, key: string, bytes: Buffer): void {
  const { omitted, itemTags } = reader.collection;
  const template = reader.templates && templatePath.exec(key);
  if (reader.templates && template) {
    const [, namespace, directory, resource] = template;
    if (directory === reader.templateDirectory) reader.templates.register(`${namespace}:${resource}`, bytes, `${reader.name}/${key}`);
    else omitted.add(directory!);
    return;
  }
  const itemTag = /^data\/([a-z0-9_.-]+)\/tags\/items?\/([a-z0-9_./-]*)\.json$/.exec(key);
  if (itemTag) itemTags.add(`${itemTag[1]}:${itemTag[2]}`);
  for (const kind of resourceKinds) {
    const match = kind.needsRewrite && !reader.rewrite ? null : kind.pattern.exec(key);
    if (!match) continue;
    const [, namespace, directory, path] = match;
    const expected = directoryFor(kind, reader.grammar.source.functionDirectory);
    if (directory !== expected) omitted.add(`${kind.parent ?? ""}${directory}`);
    else kind.read(reader, { key, namespace: namespace!, id: `${namespace}:${path}`, bytes });
    return;
  }
  if (readFunctionFile(reader, key, bytes)) return;
  const directory = unreadResourceDirectory(key);
  if (directory) omitted.add(directory);
}

type FunctionDirectory = "function" | "functions";
const directoryFor = (kind: ResourceKind, functions: FunctionDirectory) => kind.directories[functions === "functions" ? 0 : 1];

/** Which corpus source a file is, if a version with this function directory reads it (`tools/select-pack-files.ts`, #1641). */
export function corpusSource(key: string, functions: FunctionDirectory): "fn" | "predicate" | "advancement" | undefined {
  // Java also reads `functions/.mcfunction`, as the function `<namespace>:` (#1637).
  const [, directory] = /^data\/[^/]+\/(functions?)\/.*\.mcfunction$/.exec(key) ?? [];
  if (directory) return directory === functions ? "fn" : undefined;
  const kind = resourceKinds.find(kind => kind.pattern.test(key));
  const source = (["predicate", "advancement"] as const).find(name => name === kind?.directories[1]);
  return source && kind!.pattern.exec(key)![2] === directoryFor(kind!, functions) ? source : undefined;
}

/**
 * The directory of a resource Java would read but the converter leaves out. Notes such as `ReadMe.md`
 * are not resources, and function directories hold only `.mcfunction` files (#1062).
 */
export function unreadResourceDirectory(key: string): string | undefined {
  const parts = key.split("/");
  if (parts[0] !== "data" || parts.length < 4 || !/\.(?:json|nbt)$/.test(key) || /^functions?$/.test(parts[2]!)) return undefined;
  return parts[2];
}

/** Functions and function tags. False when the file is neither. */
function readFunctionFile(reader: PackReader, key: string, bytes: Buffer): boolean {
  const match = /^data\/([^/]+)\/(?:(functions?)\/(.*)\.mcfunction|(tags\/functions?)\/(.*)\.json)$/.exec(key);
  if (!match) return false;
  const directory = (match[2] ?? match[4])!, id = `${match[1]}:${match[3] ?? match[5]}`;
  if (directory.replace("tags/", "") !== reader.grammar.source.functionDirectory) reader.collection.omitted.add(directory);
  else if (match[4]) readFunctionTag(reader, key, id, bytes);
  else compileFunction(reader, key, id, bytes);
  return true;
}

function readFunctionTag({ name, pack, collection: { diagnostics, tagPaths } }: PackReader, key: string, id: string, bytes: Buffer): void {
  const tag = parseJson(bytes);
  if (tag === undefined) { diagnostics.push({ pack: name, path: key, reason: "invalid tag JSON" }); return; }
  // The runtime rejects malformed tags; ship only tags it can read.
  try { mergeFunctionTags(new Map(), {[id]: tag}); } catch (error) { diagnostics.push({ pack: name, path: key, reason: "invalid tag JSON", error: String(error) }); return; }
  pack.tags[id] = tag;
  if (!tagPaths.has(name)) tagPaths.set(name, new Map());
  tagPaths.get(name)!.set(id, key);
}

/** Recipes are converted after every pack is read; the converter reports invalid JSON. */
function readRecipe({ name, grammar, collection }: PackReader, { key, namespace, id, bytes }: ResourceFile): void {
  collection.recipeSources.set(id, {pack: name, path: key, file: key.slice(`data/${namespace}/`.length), version: grammar.version, raw: parseJson(bytes)});
}

function readEntityTypes({ name, entityTypeTags, collection }: PackReader, { key, id, bytes }: ResourceFile): void {
  try { entityTypeTags[id] = readRegistryTag(bytes, id); }
  catch (error) { collection.diagnostics.push({pack: name, path: key, reason: "invalid entity type tag JSON", error: String(error)}); }
}

function readBlockTag({ name, blockTags, collection }: PackReader, { key, id, bytes }: ResourceFile): void {
  try { blockTags[id] = readRegistryTag(bytes, id); }
  catch (error) { collection.diagnostics.push({pack: name, path: key, reason: "invalid block tag JSON", error: String(error)}); }
}

function readPredicateFile({ name, pack, grammar, rewrite, collection }: PackReader, { key, id, bytes }: ResourceFile): void {
  // The compiler diagnoses invalid JSON.
  const definition = readPredicate(parseJson(bytes), rewrite?.mappings, grammar.version);
  (pack.predicates ??= {})[id] = definition;
  for (const reason of predicateProblems(definition)) collection.diagnostics.push({pack: name, path: key, reason: "predicate unsupported", error: reason});
}

function readLootTableFile({ name, pack, grammar, rewrite, collection: { diagnostics, lootSites, lootProblems } }: PackReader, { key, namespace, id, bytes }: ResourceFile): void {
  // The reader reports invalid JSON.
  const reading = readLootTable(parseJson(bytes), rewrite?.mappings, grammar.version);
  if (reading.table) (pack.lootTables ??= {})[id] = reading.table;
  lootProblems.set(id, reading.problems);
  if (reading.problems.length) diagnostics.push({pack: name, path: key, reason: "loot table unsupported", error: reading.problems.join(" / ")});
  for (const error of reading.warnings) diagnostics.push({pack: name, path: key, reason: approximationReason(undefined, error), error});
  for (const reference of reading.references) lootSites.push({pack: name, path: key, id: reference});
  // The game itself uses tables of these names in Java, for blocks, mobs, fishing and chests.
  if (namespace === "minecraft") diagnostics.push({pack: name, path: key, reason: "vanilla loot table override limited"});
}

function readAdvancement({ name, pack, grammar, rewrite, collection: { diagnostics } }: PackReader, { key, id, bytes }: ResourceFile): void {
  const data = parseJson(bytes);
  const definition = readAdvancementDefinition(data, rewrite?.mappings, grammar.version);
  diagnoseAdvancement(definition, data, name, key, diagnostics);
  if (definition) (pack.advancements ??= {})[id] = definition;
  else diagnostics.push({pack: name, path: key, reason: "invalid advancement definition"});
}

/** Triggers that BE cannot detect or detects differently, and rewards it lacks. */
function diagnoseAdvancement(definition: AdvancementDefinition | undefined, data: unknown, name: string, key: string, diagnostics: Diagnostic[]): void {
  for (const [criterion, trigger] of Object.entries(definition?.triggers ?? {})) if ("reason" in trigger) {
    diagnostics.push({pack: name, path: key, reason: "advancement trigger unsupported", error: `${criterion}: ${trigger.reason}`});
  } else if (trigger.trigger === "inventory_changed") {
    diagnostics.push({pack: name, path: key, reason: "advancement trigger approximated", error: `${criterion}: equipment-only changes have no inventory event; armor and offhand are sampled on the next main-inventory change; player predicates are sampled at payload replay; two extra Java 26.3 slots are represented as empty`});
  } else if (trigger.trigger === "item_durability_changed") {
    diagnostics.push({pack: name, path: key, reason: "advancement trigger approximated", error: `${criterion}: only wear of the main-hand item by the player's own action is detected; armor and offhand wear has no Bedrock event`});
  } else if (trigger.trigger === "consume_item" && trigger.item?.items === undefined) {
    diagnostics.push({pack: name, path: key, reason: "advancement trigger approximated", error: `${criterion}: consume_item without item IDs detects supported vanilla consumables only; Java custom consumable components have no Bedrock equivalent`});
  }
  for (const [criterion, trigger] of Object.entries(definition?.triggers ?? {})) {
    if ("reason" in trigger || ![...(trigger.item ? [trigger.item] : []), ...trigger.items ?? []].some(testsComponents)) continue;
    diagnostics.push({pack: name, path: key, reason: "advancement item components approximated", error: `${criterion}: custom item data exists only on stacks the runtime created`});
  }
  const rewards = data && typeof data === "object" && "rewards" in data ? data.rewards as {recipes?: unknown} | null : undefined;
  // Bedrock unlocks its own recipes by itself.
  const unlocks = (Array.isArray(rewards?.recipes) ? rewards.recipes : []).filter(one => typeof one === "string" && /^(?!minecraft:).*:/.test(one));
  if (unlocks.length) diagnostics.push({pack: name, path: key, reason: "advancement recipe reward unsupported", error: unlocks.join(", ")});
}
