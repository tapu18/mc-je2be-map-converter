import type { AdvancementDefinition, BlockDefaults, CommandIR, CommandParser, LineJumps, LootTable, MappingLookup, Predicate, RewriteContext } from "@je2be/core";
import type { Diagnostic } from "./datapack-diagnostics.ts";
import type { LecternStructures } from "./lectern-structures.ts";
import type { ConvertedRecipes, RecipeSource } from "./recipes.ts";
import type { TemplateStructures } from "./template-structures.ts";
import type { GrammarOverrides, GrammarVersion } from "./world-grammar.ts";

export type DatapackRewrite = {mappings: MappingLookup; blocksJson: string; overrides?: GrammarOverrides; lecterns?: LecternStructures; templates?: TemplateStructures};

export type CollectedPack = { name: string; grammar?: string; functions: Record<string, string[]>; functionLines?: Record<string, LineJumps>; tags: Record<string, unknown>; advancements?: Record<string, AdvancementDefinition>; predicates?: Record<string, Predicate>; lootTables?: Record<string, LootTable> };

/** A function line offered for delegation to BE. */
export type NativeLine = {line: string; path: string; start: number; end: number};

export type FunctionCall = {pack: string; path: string; command: string; /** The function the line is in. */ caller: string; id: string};

/** What reading the packs gathers, in pack order, for the checks that need every pack (`datapack-checks.ts`). */
export function newCollection() {
  return {
    packs: [] as CollectedPack[],
    /** The registry tags of each pack, in the pack order that `packOrder` indexes. */
    tagPacks: [] as {name: string; entityTypeTags: Record<string, unknown>; blockTags: Record<string, unknown>}[],
    /** Lines with block conditions, whose tags resolve once every pack is read (#1275). */
    blockTagSites: [] as {pack: string; path: string; command: string; ir: CommandIR}[],
    diagnostics: [] as Diagnostic[],
    functionSites: new Map<string, {pack: string; path: string}>(),
    predicateSites: [] as {pack: string; path: string; id: string}[],
    /** Where a loot table is named: by a `loot` line, or by an entry of another table. */
    lootSites: [] as {pack: string; path: string; id: string; command?: string; /** A `data … LootTable` line (#1032). */ block?: boolean}[],
    /** What the runtime leaves out of each adopted loot table (#1132). */
    lootProblems: new Map<string, string[]>(),
    omitted: new Set<string>(),
    /** The adopted definition of each recipe: a higher pack replaces it or removes it with a filter (#1043). */
    recipeSources: new Map<string, RecipeSource>(),
    itemTags: new Set<string>(),
    /** Macro `recipe` lines wait for the recipes of every pack. */
    recipeLines: [] as ((recipes: ConvertedRecipes["known"]) => void)[],
    /** Every function line offered for delegation, in reading order. */
    pendingNative: [] as {pack: string; context: RewriteContext & {sourceVersion: string}; sites: NativeLine[]}[],
    /**
     * Block IDs named outside macro holes; their rows ship with the runtime (#692). Each keeps the default states
     * of its pack's version (#843); without a world DataVersion the versions can differ and the later pack wins.
     */
    macroBlocks: new Map<string, BlockDefaults>(),
    /** Whether the top-most definition of each function converted. Java uses only that definition (#630). */
    functionStatus: new Map<string, boolean>(),
    /** Functions, and tags as `#id`, of packs that could not be read at all (#772). */
    unreadFunctions: new Set<string>(),
    /** Where a function line calls or schedules a function, or tests its return value (#1379). */
    functionCalls: [] as FunctionCall[],
    /** Tag file of each pack, for diagnostics. */
    tagPaths: new Map<string, Map<string, string>>(),
  };
}
export type DatapackCollection = ReturnType<typeof newCollection>;

/** One pack while its files are read. Results go to `pack` and the shared `collection`. */
export type PackReader = {
  name: string;
  grammar: GrammarVersion;
  parser: CommandParser;
  pack: CollectedPack;
  entityTypeTags: Record<string, unknown>;
  blockTags: Record<string, unknown>;
  collection: DatapackCollection;
  rewrite: DatapackRewrite | undefined;
  nativeContext: (RewriteContext & {sourceVersion: string; blockDefaults: BlockDefaults; mappings: MappingLookup}) | undefined;
  nativeLines: NativeLine[];
  templates: TemplateStructures | undefined;
  /** The directory the world's version reads templates from. */
  templateDirectory: string;
};
