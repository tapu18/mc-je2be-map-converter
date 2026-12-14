import type { ParsedNode } from "../../command/parser.ts";

interface RecipeEditor {
  source: string;
  replace(start: number, end: number, text: string): void;
  unsupported(message: string): void;
  warn(message: string): void;
}

/**
 * `recipe give|take` exists in BE with the same form, and for a recipe BE knows, its success count equals Java's
 * result (#896, recipe.servers.test.ts). An unknown ID fails without an error, so the IDs decide what to report:
 * a recipe outside `minecraft:` is defined by a data pack, and its definition is not converted.
 */
export function rewriteRecipe(nodes: ParsedNode[], ed: RecipeEditor): void {
  const [action, , recipe] = nodes;
  if (recipe?.name === "*") return ed.warn("recipe の * は、レシピの解放状態が変わらなくても BE では成功する（Java は失敗する）");
  if (recipe?.value?.kind !== "resource") return ed.unsupported("recipe のレシピを読み取れない");
  const { id } = recipe.value;
  if (!id.startsWith("minecraft:")) {
    return ed.unsupported(action?.name === "take"
      ? `recipe take ${id}: データパックのレシピは BE に移していない。行は失敗するが、プレイヤーがレシピを覚えていない状態は同じ`
      : `recipe give ${id}: データパックのレシピは BE に移していない。プレイヤーはレシピを覚えず、このレシピで作れない`);
  }
  // BE's command parser stops at the slash (the brewing recipes of Java 26.3).
  if (id.includes("/")) return ed.unsupported(`recipe ${action?.name} ${id}: BE の recipe はこの形の ID を受け付けない`);
  // BE does not find a recipe without its namespace.
  if (ed.source.slice(recipe.start, recipe.end) !== id) ed.replace(recipe.start, recipe.end, id);
  ed.warn("recipe は、BE に同じ ID のレシピがなければ何もせずに失敗する");
}
