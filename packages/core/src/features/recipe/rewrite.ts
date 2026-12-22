import type { MacroTemplate } from "../../command/macro-arguments.ts";
import type { ParsedNode } from "../../command/parser.ts";

interface RecipeEditor {
  source: string;
  replace(start: number, end: number, text: string): void;
  unsupported(message: string): void;
  warn(message: string): void;
}

/** The recipe IDs the data packs define; true when the output pack has the recipe under the same ID (#1043). */
export type RecipeTable = Readonly<Record<string, boolean>>;

/** BE reads an ID without quotes only if it has no slash and neither part starts with a digit. */
const bareId = /^[a-z_][a-z0-9_.-]*:[a-z_-][a-z0-9_.-]*$/;

/**
 * `recipe give|take` exists in BE with the same form, and for a recipe BE knows, its success count equals Java's
 * result (#896, recipe.servers.test.ts). An unknown ID fails without an error, so the IDs decide what to report.
 */
export function rewriteRecipe(nodes: ParsedNode[], ed: RecipeEditor, recipes?: RecipeTable): void {
  const [action, , recipe] = nodes;
  if (recipe?.name === "*") return ed.warn("recipe の * は、レシピの解放状態が変わらなくても BE では成功する（Java は失敗する）");
  if (recipe?.value?.kind !== "resource") return ed.unsupported("recipe のレシピを読み取れない");
  const { id } = recipe.value;
  const write = (text: string) => { if (ed.source.slice(recipe.start, recipe.end) !== text) ed.replace(recipe.start, recipe.end, text); };
  if (!id.startsWith("minecraft:")) {
    if (recipes && Object.hasOwn(recipes, id)) {
      if (recipes[id]) return write(bareId.test(id) ? id : JSON.stringify(id));
      return ed.unsupported(`recipe ${action?.name} ${id}: 定義を BE に変換できなかったレシピを指している`);
    }
    return ed.unsupported(action?.name === "take"
      ? `recipe take ${id}: データパックのレシピは BE に移していない。行は失敗するが、プレイヤーがレシピを覚えていない状態は同じ`
      : `recipe give ${id}: データパックのレシピは BE に移していない。プレイヤーはレシピを覚えず、このレシピで作れない`);
  }
  // BE's command parser stops at the slash (the brewing recipes of Java 26.3).
  if (id.includes("/")) return ed.unsupported(`recipe ${action?.name} ${id}: BE の recipe はこの形の ID を受け付けない`);
  // BE does not find a recipe without its namespace.
  write(id);
  ed.warn("recipe は、BE に同じ ID のレシピがなければ何もせずに失敗する");
}

/** The pack recipes a macro `recipe` line can name, by whether the output pack has them. */
export function macroRecipes(template: MacroTemplate, recipes: RecipeTable): { converted: string[]; unconverted: string[] } {
  const argument = template.arguments.find(one => one.parser === "minecraft:resource_key" || one.parser === "minecraft:resource_location");
  const found = { converted: [] as string[], unconverted: [] as string[] };
  if (!argument) return found;
  const pattern = new RegExp(`^${argument.parts.map(part => typeof part === "string" ? part.replace(/[^a-z0-9_]/g, "\\$&") : ".*").join("")}$`);
  for (const [id, converted] of Object.entries(recipes)) if (pattern.test(id)) found[converted ? "converted" : "unconverted"].push(id);
  return found;
}
