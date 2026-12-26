// Block tags that `execute if|unless block` conditions name (#1275).
import { readFileSync } from "node:fs";
import { currentId, mergeTagDefinitions, resolveRegistryTags, type CommandIR, type FunctionTagEntry, type MappingLookup } from "@je2be/core";
import { javaTagFiles, vanillaDefinitions } from "./entity-type-tags.ts";
import type { JavaGrammarInstallation } from "./java-grammars.ts";
import type { JavaValidationContext } from "./validation-context.ts";

export const blockTagPath = /^data\/([a-z0-9_.-]+)\/tags\/(blocks?)\/([a-z0-9_./-]+)\.json$/;

type LoadedTags = {
  tags: ReadonlyMap<string, readonly string[]>;
  missing: ReadonlyMap<string, readonly string[]>;
  /** Java before 1.21.2 loads a line that names a tag it did not load, and the tag has no blocks. Later ones drop the function. */
  absentIsEmpty: boolean;
};
/** Java 1.21.2 (measured with 1.20.4, 1.21, 1.21.1, 1.21.2, 1.21.11 and 26.3). */
const rejectsAbsentTags = 4080;
type TagCondition = {id: string; states: Record<string, string>};

/** The tags of the block conditions in this level of a line. A macro hole cannot be in one: the line does not compile. */
function tagConditions(ir: CommandIR): TagCondition[] {
  return ir.context.flatMap(step => {
    const node = (step.kind === "if" || step.kind === "unless") && step.nodes[0]?.name === "block" ? step.nodes[2] : undefined;
    if (node?.value?.kind !== "block" || !node.value.tag) return [];
    return [{id: node.value.id, states: node.value.states}];
  });
}

/** The block tags as the source world's Java loads them. They are read when a condition first names one. */
export class BlockTags {
  private loaded: LoadedTags | {error: string} | undefined;
  private readonly load: () => LoadedTags | {error: string};
  private readonly mappings: MappingLookup | undefined;
  private readonly warned = new Map<string, string | undefined>();

  constructor(load: () => LoadedTags | {error: string}, mappings?: MappingLookup) {
    this.load = load;
    this.mappings = mappings;
  }

  /** The Java blocks of a tag under their current IDs, or undefined when Java rejects lines that name it or the converter cannot read it. */
  members(id: string): readonly string[] | undefined {
    this.loaded ??= this.load();
    if ("error" in this.loaded) return;
    return this.loaded.tags.get(id) ?? (this.loaded.absentIsEmpty ? [] : undefined);
  }

  /** Why a condition of this level always fails. */
  rejection(ir: CommandIR): string | undefined {
    for (const {id} of tagConditions(ir)) if (!this.members(id)) return `unsupported block tag: #${id} (${this.absence(id)})`;
  }

  /** What the conditions of this level cannot tell apart on Bedrock. */
  warnings(ir: CommandIR): string[] {
    return [...new Set(tagConditions(ir).flatMap(({id, states}) => {
      const key = JSON.stringify([id, states]);
      if (!this.warned.has(key)) this.warned.set(key, this.ambiguity(id, states));
      return this.warned.get(key) ?? [];
    }))];
  }

  /** Why `members` has no answer. */
  absence(id: string): string {
    if (this.loaded && "error" in this.loaded) return this.loaded.error;
    const missing = this.loaded?.missing.get(id);
    return missing ? `必須の参照先がなく、Java でも読み込まれない: ${missing.join(", ")}` : "変換元のワールドの Java にもない";
  }

  private ambiguity(id: string, states: Record<string, string>): string | undefined {
    const members = this.members(id);
    if (!members || !this.mappings) return;
    const {ambiguous, lost, unmapped} = this.mappings.blockTagProblems(members, states);
    const problems = [
      ...ambiguous.length ? [`タグの中と外の Java ブロックが同じになる BE のブロック: ${ambiguous.join(", ")}`] : [],
      ...lost.length ? [`状態の違いが残らない BE のブロック: ${lost.map(({id, states}) => `${id}（${states.join("・")}）`).join(", ")}`] : [],
      ...unmapped.length ? [`対応表にない Java のブロック: ${unmapped.join(", ")}`] : [],
    ];
    if (problems.length) return `ambiguous block tag: #${id} (${problems.join(" / ")})`;
  }
}

/** Merge the vanilla and pack definitions in the world's pack order, as Java does. */
export function readBlockTags(context: JavaValidationContext, grammar: JavaGrammarInstallation | undefined, packs: readonly {blockTags: Record<string, unknown>}[]): LoadedTags | {error: string} {
  const files = javaTagFiles(context, grammar);
  if (!files) return {error: "ワールドの Java の版が分からず、タグを読み取れない"};
  if (files.missing) return {error: `Java ${files.version} の server.jar か registries.json がなく、タグを読み取れない`};
  const blocks = JSON.parse(readFileSync(files.registry, "utf8"))["minecraft:block"].entries as Record<string, unknown>;
  const definitions = new Map<string, FunctionTagEntry[]>();
  for (const entry of context.packOrder) {
    if (!("builtin" in entry)) mergeTagDefinitions(definitions, packs[entry.datapack]!.blockTags);
    else if (entry.builtin === "vanilla") mergeTagDefinitions(definitions, vanillaDefinitions(files.jar, files.version, blockTagPath));
  }
  const {tags: named, skipped} = resolveRegistryTags(definitions, id => Object.hasOwn(blocks, id), () => {});
  // The registry above is the source version's, so only a release that knows an old name keeps it in a tag (#1401, #1680).
  const tags = new Map([...named].map(([id, members]) => [id, members.map(member => currentId(member, files.version))]));
  const version = context.dataVersion ?? grammar?.dataVersion;
  return {tags, absentIsEmpty: version !== undefined && version < rejectsAbsentTags, missing: new Map(skipped.map(({id, missing}) => [id, missing]))};
}
