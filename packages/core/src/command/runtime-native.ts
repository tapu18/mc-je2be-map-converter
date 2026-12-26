// Rewrite already instantiated, normalized terminals without shipping Java grammar or the full mapping tables (#452).
import { normalizeCommandIR } from "./normalize-command.ts";
import type { CommandIR, ParsedNode } from "./parser.ts";
import { MappingLookup, type BlockMapping, type MappingTables } from "../mappings/mappings.ts";
import { profileText } from "../features/text/components.ts";
import type { RecipeTable } from "../features/recipe/rewrite.ts";
import { rewriteIR, type RewriteResult } from "./rewrite-ir.ts";

const independent = new Set([
  "say", "kill", "tag", "tp", "teleport", "summon", "effect", "xp", "experience", "spawnpoint", "setworldspawn",
  "gamemode", "weather", "difficulty", "gamerule", "forceload", "tellraw", "title", "recipe",
]);
const blockCommands = new Set(["setblock", "fill"]);
const mapped = new Set(["setblock", "fill", "clone", "give", "clear", "playsound", "particle"]);

/**
 * Block rows for the block states a macro template names outside its holes (#692). The converter collects them,
 * so a concrete `setblock $(x) $(y) $(z) minecraft:gold_block` can be rewritten at run time without the full table.
 */
export interface RuntimeBlockTable {
  blocks: BlockMapping[];
  /** Java default states of the collected block IDs. */
  defaults: Record<string, Record<string, string>>;
}

/**
 * Block IDs of the template's `block_state` arguments that no macro hole touches, as the runtime looks them up:
 * the template keeps the IDs of its own release, and each expanded line is normalized (#1499).
 */
export function macroStaticBlocks(ir: CommandIR): string[] {
  const normalized = ir.macro && normalizeCommandIR(ir, ir.macro.version);
  const command = (normalized?.ok ? normalized.ir : ir).command;
  if (!command || !blockCommands.has(command.name)) return [];
  const holes = ir.macro?.arguments ?? [];
  return command.nodes.flatMap((node) => node.kind === "argument" && node.parser === "minecraft:block_state" && node.value?.kind === "block"
    && !node.value.tag && !holes.some((hole) => hole.start < node.end && hole.end > node.start) ? [node.value.id] : []);
}

/** Collect the rows and defaults the runtime needs for `ids`. Unknown IDs are left out and fail at run time as before. */
export function runtimeBlockTable(ids: Iterable<string>, mappings: MappingLookup, blockDefaults: (id: string) => Record<string, string> | undefined): RuntimeBlockTable {
  const table: RuntimeBlockTable = {blocks: [], defaults: {}};
  for (const id of [...new Set(ids)].sort()) {
    const rows = mappings.placementRows(id);
    if (!rows.length) continue;
    table.blocks.push(...rows);
    const defaults = blockDefaults(id);
    if (defaults) table.defaults[id] = defaults;
  }
  return table;
}

const tables = (blocks: BlockMapping[]): MappingTables => ({
  schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks, items: [],
});
const lookups = new WeakMap<RuntimeBlockTable, MappingLookup>();
const empty = new MappingLookup(tables([]));
function lookup(table: RuntimeBlockTable | undefined): MappingLookup {
  if (!table) return empty;
  let found = lookups.get(table);
  if (!found) lookups.set(table, found = new MappingLookup(tables(table.blocks)));
  return found;
}

/** Whether {@link rewriteRuntimeNative} can delegate a command of this name at all. */
export const rewritesAtRunTime = (name: string): boolean => independent.has(name) || blockCommands.has(name);

/** Execute/return frames have already been evaluated by the runtime. Never pass them to BE again. */
export function rewriteRuntimeNative(command: NonNullable<CommandIR["command"]>, source: string, blocks?: RuntimeBlockTable, recipes?: RecipeTable): RewriteResult {
  const reject = (message: string): RewriteResult => ({status: "unsupported", issues: [{severity: "unsupported", message}]});
  if (command.name === "place" && command.nodes[0]?.name === "template") return reject("place template のマクロ実行は未対応");
  if (mapped.has(command.name) && !(blockCommands.has(command.name) && blocks)) return reject(`${command.name} の実行時書き換えには対応表が必要 (#240)`);
  if (!mapped.has(command.name) && !independent.has(command.name)) return reject(`${command.name} の実行時書き換えは未対応`);
  if (command.name === "tellraw" && command.nodes.some(node => node.value?.kind === "text" && profileText(node.value.value).styles.has("click"))) {
    return reject("クリック付き tellraw の選択肢は変換時に決める必要がある");
  }
  // Nodes retain offsets into the full concrete Java line, including its execute/return frames.
  const prefix = source.slice(0, command.nodes[0]?.start ?? source.length).trimEnd();
  const token = /\S+$/.exec(prefix);
  if (!token) return reject("委譲する末尾命令がない");
  const head: ParsedNode = {kind: "literal", name: command.name, start: token.index, end: prefix.length};
  return rewriteIR({source, context: [], command}, head, {
    parser: {options: {textFormat: "snbt"}}, mappings: lookup(blocks), blockDefaults: (id) => blocks?.defaults[id], ...(recipes && {recipes}),
  }, head.start, true);
}
