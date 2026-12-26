// データパックの定形・不定形レシピを、BE のビヘイビアーパックのレシピにする（#1043）。
// 対応範囲の根拠は docs/findings/05-コマンドの意味の違い/1043-recipe-conversion.md。
import { isEarlierJavaRelease, readItemComponents, type CraftingRecipe, type LootTable, type MappingLookup, type RecipeResult } from "@je2be/core";
import type { VanillaRecipes } from "./vanilla-recipes.ts";

/** The definition Java uses: the one of the top-most enabled pack. */
export interface RecipeSource {
  pack: string;
  path: string;
  /** The path within its namespace, which pack filters match. */
  file: string;
  version: string;
  /** Undefined when the file is not JSON. */
  raw: unknown;
}

export interface ConvertedRecipes {
  /** Every recipe ID the packs define, and whether the output pack has it. */
  known: Record<string, boolean>;
  /** Contents of the output pack's recipes/*.json, by recipe ID. */
  files: [id: string, definition: object][];
  /** Recipes whose result the runtime completes with components, and those to tell apart from them (#1640). */
  results: RecipeResult[];
}

export interface RecipeProblem { pack: string; path: string; reason: "recipe unsupported" | "recipe overlap unchecked" | "recipe result approximated"; error: string }

/**
 * An item no player gets, defined in the output pack. BE needs an unlock condition, and `recipe give` changes nothing
 * for a recipe whose condition is `None`. Java never unlocks a pack recipe by itself.
 */
export const recipeLockItem = "je2be:recipe_lock";

/** Item tags with the same members in Java and BE, mapped (converted-world.servers.test.ts). */
export const equalItemTags = ["coals", "crimson_stems", "logs", "logs_that_burn", "mangrove_logs", "metal_nuggets", "planks",
  "soul_fire_base_blocks", "stone_bricks", "stone_crafting_materials", "stone_tool_materials", "warped_stems", "wooden_slabs", "wool"];

/** Java leaves a bucket or bottle in the grid. BE does not, and rejects a shapeless recipe with several results. */
const remainders = new Set(["water_bucket", "lava_bucket", "milk_bucket", "honey_bottle", "dragon_breath"].map(id => `minecraft:${id}`));
/** Java keeps the variant in components, which an ingredient ignores and a result without components lacks. BE keeps it in the data value. */
const variants = new Set(["potion", "splash_potion", "lingering_potion", "tipped_arrow", "goat_horn", "suspicious_stew", "firework_star",
  "firework_rocket", "filled_map", "ominous_bottle", "enchanted_book", "written_book"].map(id => `minecraft:${id}`));

class Unsupported extends Error {}
const fail = (message: string): never => { throw new Unsupported(message); };
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const resourceId = /^(?:([a-z0-9_.-]+):)?([a-z0-9_./-]+)$/;
function resource(value: unknown): string | undefined {
  const match = typeof value === "string" ? resourceId.exec(value) : undefined;
  return match ? `${match[1] ?? "minecraft"}:${match[2]}` : undefined;
}

type Choice = { item: string } | { tag: string };

/** An ingredient as Java's version of the format reads it: one entry or a list of alternatives. */
function readIngredient(raw: unknown, version: string): Choice[] {
  const legacy = isEarlierJavaRelease(version, "1.21.2");
  const one = (value: unknown): Choice => {
    const tagged = legacy ? isObject(value) && "tag" in value : typeof value === "string" && value.startsWith("#");
    const id = resource(legacy ? isObject(value) && Object.keys(value).length === 1 ? value.tag ?? value.item : undefined
      : typeof value === "string" ? value.replace(/^#/, "") : undefined);
    if (!id || id === "minecraft:air") return fail("材料の書き方を読み取れない");
    return tagged ? { tag: id } : { item: id };
  };
  const choices = Array.isArray(raw) ? raw.map(one) : [one(raw)];
  return choices.length ? choices : fail("材料の候補が空");
}

/** Cells of the grid in reading order; undefined is an empty cell. A shapeless recipe has no width. */
type Grid = { cells: (Choice[] | undefined)[]; width?: number };

/** Like Java, drop the empty rows and columns around a pattern: a smaller pattern fits anywhere in the grid. */
function readShaped(raw: Record<string, unknown>, version: string): Grid {
  const { pattern, key } = raw;
  if (!Array.isArray(pattern) || pattern.length < 1 || pattern.length > 3 || !pattern.every((row): row is string => typeof row === "string")
    || pattern.some(row => row.length < 1 || row.length > 3 || row.length !== pattern[0]!.length) || !isObject(key)) return fail("pattern か key を読み取れない");
  const used = new Set(pattern.join("").replaceAll(" ", ""));
  if (Object.keys(key).some(symbol => !used.has(symbol)) || [...used].some(symbol => !Object.hasOwn(key, symbol))) return fail("pattern と key の記号が対応しない");
  const ingredients = new Map(Object.entries(key).map(([symbol, value]) => [symbol, readIngredient(value, version)]));
  const rows = pattern.map((row, y) => row.trim() ? y : -1).filter(y => y >= 0);
  const columns = [...pattern[0]!].map((_, x) => pattern.some(row => row[x] !== " ") ? x : -1).filter(x => x >= 0);
  if (!rows.length) return fail("pattern が空");
  const [left, right] = [columns[0]!, columns.at(-1)!];
  return { width: right - left + 1, cells: pattern.slice(rows[0], rows.at(-1)! + 1).flatMap(row => [...row.slice(left, right + 1)].map(symbol => ingredients.get(symbol))) };
}

function readGrid(raw: Record<string, unknown>, version: string): Grid | undefined {
  const type = resource(raw.type);
  if (type === "minecraft:crafting_shaped") return readShaped(raw, version);
  if (type !== "minecraft:crafting_shapeless") return undefined;
  const { ingredients } = raw;
  if (!Array.isArray(ingredients) || ingredients.length < 1 || ingredients.length > 9) return fail("ingredients を読み取れない");
  return { cells: ingredients.map(one => readIngredient(one, version)) };
}

function bedrockItem(id: string, role: "材料" | "結果", mappings: MappingLookup): { item: string; data?: number } {
  if (role === "材料" && remainders.has(id)) return fail(`材料 ${id}: Java は使った後に空の容器を残すが、BE のレシピでは残せない`);
  if (variants.has(id)) return fail(`${role} ${id}: 種類の違いを BE では別の値で表すため、同じ品にならない`);
  const mapped = mappings.commandItem(id);
  if (!mapped || mapped.bedrockId === "minecraft:unknown") return fail(`${role} ${id}: BE に同じアイテムがない`);
  return { item: mapped.bedrockId, ...(mapped.data !== undefined && { data: mapped.data }) };
}

function bedrockIngredient(choices: Choice[], mappings: MappingLookup, changedTags: ReadonlySet<string>): object {
  const tag = choices.find(choice => "tag" in choice);
  if (tag && choices.length === 1) {
    if (!equalItemTags.some(name => `minecraft:${name}` === tag.tag)) return fail(`材料 #${tag.tag}: 同じ内容のアイテムタグが BE にない`);
    if (changedTags.has(tag.tag)) return fail(`材料 #${tag.tag}: データパックがこのタグの中身を変えている`);
    return { tag: tag.tag };
  }
  const items = [...new Set(choices.map(choice => "item" in choice ? choice.item : ""))];
  if (tag || items.length > 1) return fail("1つのマスに複数の候補がある材料は、BE のレシピ1個で表せない");
  return bedrockItem(items[0]!, "材料", mappings);
}

/** What the runtime adds to the plain result. */
type Completion = { names: string[]; table: LootTable; warnings: string[] };

function bedrockResult(raw: unknown, version: string, mappings: MappingLookup): { item: object; completion?: Completion } {
  const key = isEarlierJavaRelease(version, "1.20.5") ? "item" : "id";
  const id = isObject(raw) ? resource(raw[key]) : undefined;
  if (!isObject(raw) || !id || id === "minecraft:air") return fail("結果のアイテムを読み取れない");
  const names = isObject(raw.components) ? Object.keys(raw.components).map(name => name.replace(/^minecraft:/, "")) : [];
  const unknown = Object.keys(raw).filter(name => ![key, "count", "components"].includes(name));
  if (unknown.length) return fail(`結果 ${id}: ${unknown.join("、")} を BE のレシピで表せない`);
  const count = raw.count ?? 1;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 64) return fail(`結果 ${id}: 個数を読み取れない`);
  const item = { ...bedrockItem(id, "結果", mappings), count };
  if (!names.length) return { item };
  if (!mappings.scriptItem(id)) return fail(`結果 ${id}: コンポーネント（${names.join("、")}）を付ける品を、Script API が ID で見分けられない`);
  const { table, problems, warnings } = readItemComponents(id, raw.components, mappings, version);
  if (problems.length || !table) return fail(`結果 ${id}: ${problems.join("、")}`);
  return { item, completion: { names, table, warnings } };
}

// ---- 同じ材料のレシピ ----

type ItemSet = ReadonlySet<string>;
/** What a recipe accepts, as sets of Java item IDs. `loose`: each `single` once, `some` at least once, `any` in any number. */
type Accepts = { cells: (ItemSet | undefined)[]; width?: number } | { single: ItemSet[]; some?: ItemSet; any?: ItemSet } | { same: ItemSet };

const meets = (a: ItemSet, b: ItemSet): boolean => { for (const id of a) if (b.has(id)) return true; return false; };

function assignable(cells: ItemSet[], targets: ItemSet[]): boolean {
  const [first, ...rest] = cells;
  return !first || targets.some((target, index) => meets(first, target) && assignable(rest, targets.toSpliced(index, 1)));
}

function assignableLoose(cells: ItemSet[], single: ItemSet[], some?: ItemSet, any?: ItemSet, seen = false): boolean {
  const [first, ...rest] = cells;
  if (!first) return !single.length && (!some || seen);
  return single.some((set, index) => meets(first, set) && assignableLoose(rest, single.toSpliced(index, 1), some, any, seen))
    || !!some && meets(first, some) && assignableLoose(rest, single, some, any, true)
    || !!any && meets(first, any) && assignableLoose(rest, single, some, any, seen);
}

/** Whether some grid matches both recipes. Both editions then pick by their own order, which differs. */
function overlaps(a: Extract<Accepts, { cells: unknown }>, b: Accepts): boolean {
  const filled = a.cells.filter(cell => cell !== undefined);
  if ("same" in b) return filled.length === 2 && meets(new Set([...filled[0]!].filter(id => filled[1]!.has(id))), b.same);
  if ("single" in b) return assignableLoose(filled, b.single, b.some, b.any);
  const other = b.cells.filter(cell => cell !== undefined);
  if (filled.length !== other.length) return false;
  if (a.width === undefined || b.width === undefined) return assignable(filled, other);
  if (a.width !== b.width || a.cells.length !== b.cells.length) return false;
  const width = a.width;
  // Both editions also accept a pattern mirrored left to right.
  return [false, true].some(mirror => a.cells.every((cell, index) => {
    const target = b.cells[mirror ? index - index % width + width - 1 - index % width : index];
    return cell && target ? meets(cell, target) : cell === target;
  }));
}

class Vanilla {
  private readonly sets = new Map<string, ItemSet>();
  private readonly accepted: [string, Accepts][];
  readonly source: VanillaRecipes;
  constructor(source: VanillaRecipes) {
    this.source = source;
    this.accepted = [...source.recipes].flatMap(([name, raw]) => this.accepts(raw as Record<string, unknown>).map((one): [string, Accepts] => [`minecraft:${name}`, one]));
  }

  tag(name: string): ItemSet {
    let set = this.sets.get(name);
    if (!set) this.sets.set(name, set = new Set((this.source.itemTags.get(name) ?? []).flatMap(value => value.startsWith("#")
      ? [...this.tag(value.slice(1).replace(/^minecraft:/, ""))] : [resource(value)!])));
    return set;
  }

  /** The tag and the tags it contains. */
  closure(name: string): string[] {
    return [name, ...(this.source.itemTags.get(name) ?? []).filter(value => value.startsWith("#")).flatMap(value => this.closure(value.slice(1).replace(/^minecraft:/, "")))];
  }

  set(choices: Choice[]): ItemSet {
    return new Set(choices.flatMap(choice => "item" in choice ? [choice.item] : [...this.tag(choice.tag.replace(/^minecraft:/, ""))]));
  }

  grid({ cells, width }: Grid): Extract<Accepts, { cells: unknown }> {
    return { cells: cells.map(cell => cell && this.set(cell)), ...(width !== undefined && { width }) };
  }

  private accepts(raw: Record<string, unknown>): Accepts[] {
    const set = (value: unknown) => this.set(readIngredient(value, "999"));
    const grid = readGrid(raw, "999");
    if (grid) return [this.grid(grid)];
    switch (String(raw.type).replace(/^minecraft:(?:crafting_)?/, "")) {
      case "transmute": return [{ single: [set(raw.input), set(raw.material)] }];
      case "dye": return [{ single: [set(raw.target)], some: set(raw.dye) }];
      case "special_firework_star_fade": return [{ single: [set(raw.target)], some: set(raw.dye) }];
      case "special_bookcloning": return [{ single: [set(raw.source)], some: set(raw.material) }];
      case "special_bannerduplicate": return [{ single: [set(raw.banner), set(raw.banner)] }];
      case "special_shielddecoration": return [{ single: [set(raw.target), set(raw.banner)] }];
      case "special_firework_rocket": return [{ single: [set(raw.shell)], some: set(raw.fuel), any: set(raw.star) }];
      case "special_firework_star": return [{ single: [set(raw.fuel)], some: set(raw.dye),
        any: new Set([...Object.values(raw.shapes as object), raw.trail, raw.twinkle].flatMap(value => [...set(value)])) }];
      case "special_repairitem": return [{ same: this.tag("enchantable/durability") }];
      case "decorated_pot": return [{ width: 3, cells: [undefined, set(raw.back), undefined, set(raw.left), undefined, set(raw.right), undefined, set(raw.front), undefined] }];
      // Imbuing and map extending need a lingering potion or a filled map, which are never converted as ingredients.
      default: return [];
    }
  }

  overlaps(accepts: Extract<Accepts, { cells: unknown }>): string[] {
    return this.accepted.filter(([, other]) => overlaps(accepts, other)).map(([id]) => id);
  }

  /** The recipes that can make this item, with what they accept. Some special recipes return one of their ingredients. */
  makers(item: string): [id: string, accepts: Accepts][] {
    return this.accepted.filter(([id, accepts]) => {
      const { result } = this.source.recipes.get(id.slice("minecraft:".length)) as { result?: unknown };
      return isObject(result) && result.id !== undefined ? resource(result.id) === item : itemsOf(accepts).some(set => set.has(item));
    });
  }
}

const itemsOf = (accepts: Accepts): ItemSet[] => "same" in accepts ? [accepts.same]
  : "single" in accepts ? [...accepts.single, accepts.some, accepts.any].filter(set => set !== undefined) : accepts.cells.filter(cell => cell !== undefined);
const sameSet = (a: ItemSet | undefined, b: ItemSet | undefined): boolean => a === b || !!a && !!b && a.size === b.size && [...a].every(id => b.has(id));
/** Whether both recipes accept exactly the same grids. */
function sameGrid(a: Extract<Accepts, { cells: unknown }>, b: Accepts): boolean {
  if (!("cells" in b) || a.width !== b.width || a.cells.length !== b.cells.length) return false;
  const { width } = a;
  if (width !== undefined) return [false, true].some(mirror => a.cells.every((cell, index) => sameSet(cell, b.cells[mirror ? index - index % width + width - 1 - index % width : index])));
  const left = [...b.cells];
  return a.cells.every(cell => { const at = left.findIndex(other => sameSet(cell, other)); if (at >= 0) left.splice(at, 1); return at >= 0; });
}

/** Whether what lies in a grid of `other` can look like one of `own`: "never", or only when the other items are ignored, or always. */
function likeness(own: Extract<Accepts, { cells: unknown }>, other: Accepts, item: string): "never" | "partly" | "always" {
  const mine = itemsOf(own), theirs = "same" in other ? [new Set([item])] : itemsOf(other);
  if (!mine.every(cell => theirs.some(set => meets(cell, set)))) return "never";
  // A special recipe is no crafting recipe that the runtime could compare.
  return !("cells" in other) || theirs.every(set => mine.some(cell => meets(cell, set))) ? "always" : "partly";
}

const resultOf = (raw: unknown): { id?: string; count: unknown } => {
  const result = isObject(raw) && isObject(raw.result) ? raw.result : {};
  const id = resource(result.id ?? result.item);
  return { ...(id && { id }), count: result.count ?? 1 };
};

/** Compile the adopted definitions. `packTags`: item tags the packs define or extend. `vanilla` loads the game's own recipes. */
export function convertRecipes(sources: ReadonlyMap<string, RecipeSource>, packTags: ReadonlySet<string>, mappings: MappingLookup, vanilla: VanillaRecipes | undefined): { recipes: ConvertedRecipes; problems: RecipeProblem[] } {
  const recipes: ConvertedRecipes = { known: {}, files: [], results: [] };
  const rivals = new Map<string, CraftingRecipe>();
  const problems: RecipeProblem[] = [];
  const game = vanilla && new Vanilla(vanilla);
  const changedTags = new Set(equalItemTags.filter(name => (game ? game.closure(name) : [name]).some(one => packTags.has(`minecraft:${one}`))
    || !game && packTags.size > 0).map(name => `minecraft:${name}`));
  const ordered = [...sources].sort(([a], [b]) => a < b ? -1 : 1);
  const sets = game ?? new Vanilla({ recipes: new Map(), itemTags: new Map() });
  const grids = new Map<string, Extract<Accepts, { cells: unknown }>>();
  for (const [id, { raw, version }] of ordered) {
    try { const grid = isObject(raw) ? readGrid(raw, version) : undefined; if (grid) grids.set(id, sets.grid(grid)); } catch (error) { if (!(error instanceof Unsupported)) throw error; }
  }
  for (const [id, { pack, path, version, raw }] of ordered) {
    recipes.known[id] = false;
    try {
      if (!isObject(raw)) { fail("JSON を読み取れない"); continue; }
      if (id.startsWith("minecraft:")) fail("バニラのレシピの上書き・追加（minecraft 名前空間）は未対応で、BE ではバニラのレシピのまま残る");
      const grid = readGrid(raw, version);
      if (!grid) { fail(`レシピの種類 ${String(raw.type)} は未対応`); continue; }
      const result = bedrockResult(raw.result, version, mappings);
      const cells = grid.cells.map(cell => cell && bedrockIngredient(cell, mappings, changedTags));
      const own = grids.get(id)!;
      const made = resultOf(raw);
      // A vanilla recipe that differs only in the components: whichever Bedrock picks, the player gets the pack's result.
      const twins = result.completion && game ? game.overlaps(own).filter(name => {
        const other = resultOf(game.source.recipes.get(name.slice("minecraft:".length)));
        return other.id === made.id && other.count === made.count && game.makers(made.id!).some(([maker, accepts]) => maker === name && sameGrid(own, accepts));
      }) : [];
      const other = [...grids].find(([name, accepts]) => name !== id && overlaps(own, accepts))?.[0] ?? game?.overlaps(own).find(name => !twins.includes(name));
      if (other) fail(`同じ材料で ${other} も作れ、どちらの結果になるかが Java と BE で違い得る`);
      if (result.completion) {
        const craft = (name: string): CraftingRecipe => {
          const read = craftingRecipe(name, sources, { [name]: true }, mappings, vanilla);
          return typeof read === "string" ? fail(`結果 ${made.id}: 作ったことを材料から見分けられない（${name}）ため、コンポーネント（${result.completion!.names.join("、")}）を付けられない`) : read;
        };
        const makers: [string, Accepts][] = [...[...grids].filter(([name]) => name !== id && resultOf(sources.get(name)!.raw).id === made.id), ...game?.makers(made.id!) ?? []];
        for (const [name, accepts] of makers) {
          const alike = twins.includes(name) ? "never" : likeness(own, accepts, made.id!);
          if (alike === "always") fail(`結果 ${made.id}: 同じ種類の材料から ${name} でも同じ品ができ、どちらで作ったかを BE で見分けられないため、コンポーネント（${result.completion.names.join("、")}）を付けられない`);
          if (alike === "partly") rivals.set(name, craft(name));
        }
        recipes.results.push([id, craft(id), result.completion.table]);
        problems.push({ pack, path, reason: "recipe result approximated", error: `${id}: 結果のコンポーネント（${result.completion.names.join("、")}）は、作った品を持ち物に入れるか捨てたときにランタイムが付ける。クラフターで作った品には付かない`
          + (twins.length ? `。${twins.join("、")} と材料も品も同じで、Java でどちらになるかは版と ID の順で決まるが、BE では常にこのレシピの結果にする` : "") + result.completion.warnings.map(warning => `。${warning}`).join("") });
      }
      const { width } = grid;
      const symbols = "ABCDEFGHI";
      recipes.files.push([id, { format_version: "1.21.0", [width === undefined ? "minecraft:recipe_shapeless" : "minecraft:recipe_shaped"]: {
        description: { identifier: id }, tags: ["crafting_table"], unlock: [{ item: recipeLockItem }],
        ...(width === undefined ? { ingredients: cells } : {
          pattern: Array.from({ length: cells.length / width }, (_, y) => cells.slice(y * width, (y + 1) * width).map((cell, x) => cell ? symbols[y * width + x] : " ").join("")),
          key: Object.fromEntries(cells.flatMap((cell, index) => cell ? [[symbols[index]!, cell]] : [])),
        }),
        result: result.item,
      } }]);
      recipes.known[id] = true;
      if (!game) problems.push({ pack, path, reason: "recipe overlap unchecked", error: `${id}: server.jar がなく、バニラのレシピとの重なりを確認していない` });
    } catch (error) {
      if (!(error instanceof Unsupported)) throw error;
      problems.push({ pack, path, reason: "recipe unsupported", error: `${id}: ${error.message}` });
    }
  }
  const completed = new Set(recipes.results.map(([id]) => id));
  for (const [id, craft] of rivals) if (!completed.has(id) && recipes.known[id] !== false) recipes.results.push([id, craft]);
  return { recipes, problems };
}

/**
 * What a recipe takes and makes, in the item IDs Bedrock scripts read, for the detection of `recipe_crafted` (#1633).
 * A string is the reason why the players of the converted world cannot craft it in a way the runtime sees.
 */
export function craftingRecipe(id: string, sources: ReadonlyMap<string, RecipeSource>, known: ConvertedRecipes["known"], mappings: MappingLookup, vanilla: VanillaRecipes | undefined): CraftingRecipe | string {
  const source = sources.get(id);
  if (source && !known[id]) return `recipe ${id} is not converted`;
  const raw = source ? source.raw : id.startsWith("minecraft:") ? vanilla?.recipes.get(id.slice("minecraft:".length)) : undefined;
  if (!isObject(raw)) return vanilla || source ? `recipe ${id} does not exist` : `recipe ${id} is unknown without server.jar`;
  try {
    const version = source?.version ?? "999", grid = readGrid(raw, version);
    if (!grid) return `recipe ${id}: only shaped and shapeless crafting is detected, not ${String(raw.type)}`;
    const sets = new Vanilla(vanilla ?? { recipes: new Map(), itemTags: new Map() });
    const cells = grid.cells.flatMap(cell => cell ? [[...new Set([...sets.set(cell)].flatMap(one => mappings.scriptItem(one) ?? []))]] : []);
    if (cells.some(cell => !cell.length)) return `recipe ${id}: an ingredient has no item ID of its own on Bedrock`;
    const { id: item, item: legacy, count } = raw.result as { id?: unknown; item?: unknown; count?: unknown };
    const result = mappings.scriptItem(resource(item ?? legacy) ?? "");
    if (!result) return `recipe ${id}: the result has no item ID of its own on Bedrock`;
    return { cells, result: { id: result, count: typeof count === "number" ? count : 1 } };
  } catch (error) {
    if (!(error instanceof Unsupported)) throw error;
    return `recipe ${id}: ${error.message}`;
  }
}
