// 独自クラフトの代わりの書き直しを、レシピの表から作る（#1044）。自作のテストと、手元の配布ワールドの書き直しが同じ生成を使う。
import { readFileSync } from "node:fs";

export interface CraftRecipe {
  /** 関数とタグの名前に使う */
  id: string;
  label: string;
  small: boolean;
  /** `item` は Java の ID、`bedrock` は BE で違うときの ID */
  materials: { item: string; bedrock?: string; name: string; count: number }[];
  /** `give` に渡す結果のアイテム */
  result: string;
}
export interface CraftNames { namespace: string; /** 一時的な値に使う、既存のスコア */ objective: string }

export const craftTag = (id: string) => `craft.${id}`;
export const craftFunction = ({ namespace }: CraftNames, id: string) => `${namespace}:craft/${id}`;

/** 解放と材料をすべて確かめてから、同じ tick の中で材料を消して結果を渡す。足りなければ何も変えない。 */
export function craftLines({ objective }: CraftNames, recipe: CraftRecipe): string[] {
  return [
    `execute unless entity @s[tag=${craftTag(recipe.id)}] run return fail`,
    ...recipe.materials.flatMap(({ item, count }) => [
      `execute store result score #craft ${objective} if items entity @s container.* ${item}`,
      `execute unless score #craft ${objective} matches ${count}.. run return fail`,
    ]),
    ...recipe.materials.map(({ item, count }) => `clear @s ${item} ${count}`),
    `give @s ${recipe.result} 1`,
    "return 1",
  ];
}

export function craftScript(names: CraftNames, recipes: readonly CraftRecipe[], foods: readonly { item: string; name: string }[]): string {
  const rows = recipes.map(({ id, label, small, materials }) => ({
    tag: craftTag(id), run: craftFunction(names, id), label, small,
    materials: materials.map(({ item, bedrock = item, name, count }) => ({ item: bedrock, name, count })),
  }));
  const list = (values: readonly unknown[]) => values.map(value => `\n  ${JSON.stringify(value)},`).join("") + "\n";
  return readFileSync(new URL("./craft-list.ts", import.meta.url), "utf8")
    .replace("/* RECIPES */", () => list(rows)).replace("/* FOODS */", () => list(foods));
}
