import { expect, it } from "vitest";
import { CraftingGrid, type CraftingRecipe } from "./crafting.ts";

const planks = ["oak_planks", "birch_planks"];
const recipes = new Map<string, CraftingRecipe>([
  ["stick", {cells: [planks, planks], result: {id: "stick", count: 4}}],
  ["bamboo", {cells: [["bamboo"], ["bamboo"]], result: {id: "stick", count: 1}}],
  ["mixed", {cells: [planks, ["oak_planks"], ["coal"]], result: {id: "torch", count: 1}}],
  ["copy", {cells: [["map"], ["paper"]], result: {id: "map", count: 2}}],
]);
/** Each step is one tick, as `item: gained`. The result is the recipe and the ingredients of every craft. */
function play(...ticks: Record<string, number>[]): string[][] {
  const grid = new CraftingGrid();
  return ticks.map(tick => grid.settle(Object.entries(tick).map(([id, delta]) => ({item: {id, count: 1, max: 64}, delta})), recipes)
    .map(({recipe, ingredients}) => `${recipe}: ${ingredients.map(({id}) => id).join(" ")}`));
}

it("finds the recipe that the items in the grid pay for", () => {
  expect(play({oak_planks: -1}, {birch_planks: -1}, {stick: 4})).toEqual([[], [], [expect.stringMatching(/^stick: (oak_planks birch_planks|birch_planks oak_planks)$/)]]);
  // A shift click makes all of them at once, and the recipe book lays and takes in one tick.
  expect(play({oak_planks: -4}, {stick: 8})[1]).toEqual(["stick: oak_planks oak_planks", "stick: oak_planks oak_planks"]);
  expect(play({stick: 4, oak_planks: -2})).toEqual([["stick: oak_planks oak_planks"]]);
  expect(play({bamboo: -2}, {stick: 1})[1]).toEqual(["bamboo: bamboo bamboo"]);
});

it("uses what lies in the grid only once", () => {
  expect(play({oak_planks: -2}, {stick: 4}, {stick: 4})).toEqual([[], ["stick: oak_planks oak_planks"], []]);
  expect(play({oak_planks: -3}, {stick: 4}, {oak_planks: 1}, {oak_planks: -1}, {stick: 4}).slice(1)).toEqual([["stick: oak_planks oak_planks"], [], [], []]);
});

it("ignores items that come back, move or come from elsewhere", () => {
  expect(play({oak_planks: -2}, {oak_planks: 2}, {stick: 4})).toEqual([[], [], []]);
  expect(play({stick: 4})).toEqual([[]]);
  expect(play({oak_planks: -2}, {stick: 3})).toEqual([[], []]);
  expect(play({oak_planks: -1}, {stick: 4})).toEqual([[], []]);
});

it("assigns cells that accept several items, and a result that is an ingredient too", () => {
  expect(play({oak_planks: -1, birch_planks: -1, coal: -1}, {torch: 1})[1]).toEqual(["mixed: birch_planks oak_planks coal"]);
  expect(play({map: -1, paper: -1}, {map: 2})[1]).toEqual(["copy: map paper"]);
  expect(play({map: -1, paper: -1}, {map: 1})[1]).toEqual([]);
});

it("keeps the stack that was laid, and nets a move between two slots of one tick", () => {
  const grid = new CraftingGrid(), stack = (id: string, count: number) => ({id, count, max: 64});
  const moved = stack("oak_planks", 5);
  expect(grid.settle([{item: moved, delta: -5}, {item: moved, delta: 5}], recipes)).toEqual([]);
  expect(grid.settle([{item: moved, delta: -5}, {item: stack("oak_planks", 3), delta: 3}], recipes)).toEqual([]);
  const [craft] = grid.settle([{item: stack("stick", 4), delta: 4}], recipes);
  expect(craft!.ingredients).toEqual([moved, moved]);
});

it("takes the recipe that uses every kind of item in the grid (#1640)", () => {
  const same = new Map<string, CraftingRecipe>([
    ["part", {cells: [["dirt"], ["dirt"], ["dirt"]], result: {id: "seal", count: 1}}], ["whole", {cells: [["dirt"], ["stone"]], result: {id: "seal", count: 1}}],
  ]);
  const made = (laid: Record<string, number>) => {
    const grid = new CraftingGrid(), tick = (items: Record<string, number>) => grid.settle(Object.entries(items).map(([id, delta]) => ({item: {id, count: 1, max: 64}, delta})), same);
    tick(laid);
    return tick({seal: 1}).map(({recipe}) => recipe);
  };
  expect(made({dirt: -3, stone: -1})).toEqual(["whole"]);
  expect(made({dirt: -3})).toEqual(["part"]);
});
