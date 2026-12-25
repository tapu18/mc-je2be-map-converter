import { expect, it } from "vitest";
import { namedTags, usesPosition } from "./line-source.ts";

it.each([
  ["scoreboard players add #a b 1", false],
  ["execute as @e[tag=a] at @s run tp @s ~ ~1 ~", false],
  ["execute as @e[distance=..5] at @s run say a", true],
  ["setblock ~ ~ ~ stone", true],
  ["execute if entity @e[x=1,y=2,z=3,dx=4] run say a", true],
  ["tag @p add a", true],
  ["execute if predicate a:b run say a", true],
])("tells whether %s uses the position of its caller", (source, expected) => { expect(usesPosition(source)).toBe(expected); });

it("names the tags that a line looks at, unless it may look at all", () => {
  expect([...namedTags("execute as @e[tag=a,tag=!b.c] run tag @s add d")!]).toEqual(["a", "b.c"]);
  expect([...namedTags("say a")!]).toEqual([]);
  for (const source of ["kill @e[tag=]", "kill @e[tag=!,type=pig]", "execute if entity @e[nbt={Tags:[\"a\"]}]", "execute if predicate a:b"]) expect(namedTags(source)).toBeUndefined();
});
