import { expect, it } from "vitest";
import { parseSnbt } from "../../command/snbt.ts";
import type { EntitySelector } from "../../command/arguments.ts";
import type { NbtTag } from "../../nbt/nbt.ts";
import type { ExecutionHost, RuntimeEntity } from "../../runtime/context.ts";
import { matchesEntityName, namesNonPlayers } from "./name.ts";

const entity = (type: string): RuntimeEntity => ({id: "a", type, tags: [], position: [0, 0, 0], rotation: [0, 0], dimension: "minecraft:overworld", eyeHeight: 1});
const host = (custom?: string, item?: {id?: string; name?: string}): ExecutionHost => ({
  entities: () => [], readBlock: () => undefined,
  readEntityField: () => custom === undefined ? {} : {value: parseSnbt(custom)},
  readEntityItemNbt: (_id, path) => {
    const last = path.at(-1);
    const found: NbtTag | undefined = last?.kind !== "key" ? undefined : last.key === "id" ? item?.id === undefined ? undefined : {type: "string", value: item.id}
      : item?.name === undefined ? undefined : parseSnbt(item.name);
    return {ok: true, values: found ? [found] : []};
  },
});
const error = (reason: string) => ({error: `unsupported entity selection: name= cannot read ${reason}`});

// The expected texts were measured on Java 26.3 (docs/findings/05-コマンドの意味の違い/1210-selector-name.md).
it.each([
  ['"Bessie"', "Bessie"], ['"§cBessie"', "§cBessie"], ['{text:"Be",color:"red",extra:[{text:"ss"},"ie"]}', "Bessie"], ['["A","B"]', "AB"],
  ['{keybind:"key.jump"}', "key.jump"], ['{selector:"@s"}', "@s"], ['{score:{name:"a",objective:"b"}}', ""], ['{storage:"a:b",nbt:"c"}', ""], ['""', ""],
])("compares the plain text of %s", (custom, text) => {
  expect(matchesEntityName(host(custom), entity("minecraft:cow"), text)).toBe(true);
  expect(matchesEntityName(host(custom), entity("minecraft:cow"), "Cow")).toBe(false);
});

it("fails for a name that depends on translations instead of guessing", () => {
  expect(matchesEntityName(host('{translate:"entity.minecraft.pig"}'), entity("minecraft:cow"), "Pig")).toEqual(error("the text of CustomName"));
});

it("falls back to the type, and to the item of a dropped stack", () => {
  const type = (id: string, name: string) => matchesEntityName(host(), entity(id), name);
  expect([type("minecraft:cow", "Cow"), type("minecraft:tnt", "Primed TNT"), type("minecraft:tnt", "Tnt"), type("minecraft:oak_chest_boat", "Oak Boat with Chest")]).toEqual([true, true, false, true]);
  const item = (id: string, name: string, wanted: string) => matchesEntityName(host(undefined, {id, ...(name && {name})}), entity("minecraft:item"), wanted);
  expect([item("minecraft:cooked_beef", "", "Steak"), item("minecraft:stick", '{text:"Wand",color:"gold"}', "Wand"), item("minecraft:stick", '"Wand"', "Stick")]).toEqual([true, true, false]);
});

it("fails only for a wanted name that the unreadable data could give", () => {
  expect(matchesEntityName(host(), entity("minecraft:villager"), "Farmer")).toEqual(error("the name of minecraft:villager"));
  expect(matchesEntityName(host(), entity("minecraft:villager"), "Bessie")).toBe(false);
  expect(matchesEntityName(host('"Farmer"'), entity("minecraft:villager"), "Farmer")).toBe(true);
  const potion = host(undefined, {id: "minecraft:potion"});
  expect(matchesEntityName(potion, entity("minecraft:item"), "Potion of Swiftness")).toEqual(error("the name of minecraft:potion"));
  expect(matchesEntityName(potion, entity("minecraft:item"), "Bessie")).toBe(false);
});

it("leaves selectors of players to Bedrock", () => {
  const name = {key: "name", negated: false, value: {kind: "string", value: "A"}} as const;
  const type = (id: string) => ({key: "type", negated: false, value: {kind: "resource", id, tag: false}}) as const;
  const selector = (variable: string, ...args: EntitySelector["arguments"]): EntitySelector => ({variable, arguments: args} as EntitySelector);
  expect([selector("a", name), selector("e", name, type("minecraft:player")), selector("e"), selector("e", name), selector("s", name), selector("e", name, type("minecraft:cow"))].map(namesNonPlayers))
    .toEqual([false, false, false, true, true, true]);
});
