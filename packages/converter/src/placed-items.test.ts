import { child, MappingLookup, nbt, parseSnbt, type MappingTables, type NbtCompound } from "@je2be/core";
import { describe, expect, it } from "vitest";
import { collectWarnings, describeScope, isJapanese, renderMarkdownReport } from "./convert-report.ts";
import type { ConvertReport } from "./convert.ts";
import { blockEntityItem, isSingleStack, planItem, restoreItem, stripEmptyingPredicates } from "./item-restore.ts";
import { emptyPlacedItemReport, placedItemsInChunk, type PlacedItemReport } from "./placed-items.ts";

const block = (id: string, bedrock = id) => ({ java: { id: `minecraft:${id}`, states: {} }, bedrock: { id: `minecraft:${bedrock}`, states: {} } });
const mappings = new MappingLookup({ schemaVersion: 1, blocks: [block("dirt"), block("stone"), block("grass_block", "grass")], items: [] } as unknown as MappingTables);
const snbt = (text: string) => parseSnbt(text) as NbtCompound;
function inspect(blockEntities: string[], dataVersion = 5023): PlacedItemReport {
  const report = emptyPlacedItemReport();
  const chunk = nbt.compound({ DataVersion: nbt.int(dataVersion), block_entities: nbt.list("compound", blockEntities.map(snbt)) });
  placedItemsInChunk(chunk, "minecraft:overworld", undefined, report, mappings);
  return report;
}
const chest = (items: string) => `{id:"minecraft:chest",x:1,y:2,z:3,Items:[${items}]}`;
const kinds = (report: PlacedItemReport) => report.issues.map(issue => [issue.kind, issue.fields]);
const component = (data: string, dataVersion?: number) => kinds(inspect([chest(`{Slot:0b,id:"minecraft:stick",count:1,components:{${data}}}`)], dataVersion));
const tag = (data: string, id = "stick") => kinds(inspect([chest(`{Slot:0b,id:"minecraft:${id}",Count:1b,tag:{${data}}}`)], 3700));

describe("placed container items (#842)", () => {
  it("reports nothing for plain items and data that Chunker keeps", () => {
    expect(inspect([chest(`{Slot:0b,id:"minecraft:stick",count:1}`)])).toEqual({ containers: 1, items: 1, issues: [] });
    expect(component(`"minecraft:custom_name":{text:"Key",color:"red",italic:0b},"minecraft:lore":["a"],"minecraft:damage":3,"minecraft:enchantments":{"minecraft:sharpness":3},"minecraft:custom_data":{}`)).toEqual([]);
    expect(tag(`Damage:3,display:{Name:'"a"',color:255},Enchantments:[{id:"minecraft:mending",lvl:1s}],CanDestroy:["minecraft:dirt"],Unbreakable:0b`)).toEqual([]);
    expect(inspect([`{id:"minecraft:chest",x:0,y:0,z:0,Items:[]}`, `{id:"minecraft:sign",x:0,y:0,z:0}`])).toEqual(emptyPlacedItemReport());
  });

  it("reports the effects of potions and stews saved before 1.20.2 (#1668)", () => {
    const old = (id: string, data: string, version: number) => kinds(inspect([chest(`{Slot:0b,id:"minecraft:${id}",Count:1b,tag:{${data}}}`)], version));
    expect(old("potion", "CustomPotionEffects:[{Id:1}]", 3465)).toEqual([["dropped", ["custom_potion_effects"]]]);
    expect(old("suspicious_stew", "Effects:[{EffectId:1}]", 3465)).toEqual([["dropped", ["effects"]]]);
    // Only the map's own data on another item.
    expect(old("stick", "CustomPotionEffects:[{Id:1}]", 3465)).toEqual(old("stick", "CustomPotionEffects:[{Id:1}]", 3578));
  });

  it("merges the same stack in several slots and separates different data", () => {
    const key = (slot: number, data: string) => `{Slot:${slot}b,id:"minecraft:stick",count:1,components:{"minecraft:custom_data":${data},"minecraft:food":{}}}`;
    expect(inspect([chest([key(0, "{a:1}"), key(4, "{a:2}")].join(","))])).toEqual({ containers: 1, items: 2, issues: [
      { kind: "dropped", dimension: "minecraft:overworld", pos: [1, 2, 3], container: "minecraft:chest", slots: [0, 4], item: "minecraft:stick", fields: ["minecraft:food"] },
    ] });
  });

  it("restores permissions that name block IDs and reports the others", () => {
    const field = "minecraft:can_break";
    for (const data of [`{blocks:["minecraft:dirt","minecraft:stone"]}`, `[{blocks:"minecraft:dirt"},{blocks:"minecraft:stone"}]`]) expect(component(`"${field}":${data}`)).toEqual([]);
    expect(component(`"${field}":[{blocks:"minecraft:dirt"},{blocks:"#minecraft:logs"}]`)).toEqual([["adventure", [field]]]);
    expect(component(`"${field}":{predicates:[{blocks:["minecraft:dirt","minecraft:stone"]}]}`, 4189)).toEqual([]);
    expect(component(`"${field}":{predicates:[{blocks:"#minecraft:logs"}]}`, 4189)).toEqual([["adventure", [field]]]);
    expect(component(`"${field}":{predicates:[{blocks:"minecraft:oak_log",state:{axis:"x"}}]}`, 4189)).toEqual([["adventure", [`${field}（ブロック ID 以外の条件）`]]]);
  });

  it("treats unknown tag keys as the map's own data and unknown components as unverified", () => {
    expect(tag("resource:1b,number:2,CustomModelData:5,HideFlags:1")).toEqual([["appearance", ["CustomModelData"]], ["dropped", ["HideFlags"]]]);
    // A key that some items of the old versions use is not known to be the map's own.
    expect(tag("Variant:1")).toEqual([["custom_data", ["Variant"]]]);
    expect(component(`"minecraft:lodestone_tracker":{},"other:thing":1`)).toEqual([["unverified", ["minecraft:lodestone_tracker", "other:thing"]]]);
    expect(component(`"minecraft:enchantments":{"minecraft:sweeping_edge":1,"map:custom":1}`)).toEqual([
      ["dropped", ["minecraft:enchantments（sweeping_edge）"]], ["unverified", ["minecraft:enchantments（map:custom）"]]]);
  });

  it("finds click events in books of lecterns in each saved text format", () => {
    const lectern = (book: string) => `{id:"minecraft:lectern",x:1,y:2,z:3,Page:0,Book:${book}}`;
    const pages = (raw: string) => lectern(`{id:"minecraft:written_book",count:1,components:{"minecraft:written_book_content":{title:{raw:"T"},author:"A",pages:[{raw:${raw}}]}}}`);
    const click = [["book_click", ["minecraft:written_book_content.pages"]]];
    expect(kinds(inspect([pages(`{text:"a",extra:[{text:"b",click_event:{action:"change_page",page:2}}]}`)]))).toEqual(click);
    expect(kinds(inspect([pages(`'{"text":"a","clickEvent":{"action":"run_command","value":"/say"}}'`)], 4189))).toEqual(click);
    // A page that only quotes the key as plain text is not a click.
    expect(kinds(inspect([pages(`'"clickEvent"'`)], 4189))).toEqual([]);
    const old = (page: string) => inspect([lectern(`{id:"minecraft:written_book",Count:1b,tag:{title:"T",author:"A",pages:['${page}']}}`)], 3700);
    expect(old(`{"text":"a","clickEvent":{"action":"run_command","value":"/say"}}`).issues).toEqual([
      { kind: "book_click", dimension: "minecraft:overworld", pos: [1, 2, 3], container: "minecraft:lectern", item: "minecraft:written_book", fields: ["pages"] }]);
    // Saved pages can hold raw line breaks inside the JSON strings.
    expect(kinds(old(`["",{"text":"a\nb","clickEvent":{"action":"run_command","value":"/say"}}]`))).toEqual([["book_click", ["pages"]]]);
    expect(kinds(old(`{"text":`))).toEqual([["unverified", ["pages（読み取れない JSON）"]]]);
  });

  it("looks into nested containers of both formats", () => {
    expect(inspect([chest(`{Slot:5b,id:"minecraft:shulker_box",count:1,components:{"minecraft:container":[{slot:0,item:{id:"minecraft:bundle",count:1,components:{"minecraft:bundle_contents":[{id:"minecraft:stick",count:1,components:{"minecraft:food":{}}}]}}}]}}`)]).issues)
      .toMatchObject([{ kind: "dropped", slots: [5], item: "minecraft:stick", within: ["minecraft:shulker_box", "minecraft:bundle"] }]);
    expect(tag(`BlockEntityTag:{Items:[{Slot:0b,id:"minecraft:stick",Count:1b,tag:{HideFlags:1}}]}`, "shulker_box")).toEqual([["dropped", ["HideFlags"]]]);
  });
});

describe("data put back on converted items (#906)", () => {
  const module = "00000000-0000-0000-0000-000000000000";
  const plan = (stack: string, json = false) => {
    const tag = snbt(stack);
    return planItem(tag, child(tag, "id")!.value as string, json, mappings).restore;
  };
  const plainPlan = (stack: string, json = false) => {
    const { components, ...rest } = plan(stack, json);
    return { ...rest, ...(components && { components: [...components.value.keys()] }) };
  };

  it("reads the components of every saved format", () => {
    expect(plainPlan(`{id:"minecraft:stick",components:{"minecraft:item_name":"N","minecraft:custom_data":{a:1},"minecraft:can_place_on":{blocks:"grass_block"},"minecraft:unbreakable":{},"minecraft:damage":3}}`))
      .toEqual({ name: "N", canPlaceOn: ["minecraft:grass"], unbreakable: true, components: ["minecraft:item_name", "minecraft:custom_data"] });
    const old = plan(`{id:"minecraft:stick",tag:{key:1b,CustomModelData:5,display:{Name:'{"text":"K","color":"red"}',Lore:['"L"']},Damage:3,Unbreakable:1b}}`, true);
    expect(old).toMatchObject({ name: "§cK", lore: ["L"], unbreakable: true });
    expect(old.components).toEqual(snbt(`{"minecraft:custom_data":{key:1b},"minecraft:custom_model_data":{floats:[5f]}}`));
    expect(plan(`{id:"minecraft:stick",components:{"minecraft:custom_model_data":5}}`).components).toEqual(snbt(`{"minecraft:custom_model_data":{floats:[5f]}}`));
  });

  it("keeps the name of Chunker where Bedrock has no static text", () => {
    expect(plainPlan(`{id:"minecraft:stick",components:{"minecraft:custom_name":{translate:"item.minecraft.apple"},"minecraft:item_name":"N"}}`)).toEqual({ components: ["minecraft:item_name"] });
    expect(plan(`{id:"minecraft:stick",components:{"minecraft:custom_data":{}}}`)).toEqual({});
  });

  it("removes only the predicates that make Chunker drop the container", () => {
    const items = snbt(`{Items:[{components:{"minecraft:container":[{item:{components:{"minecraft:can_break":[{},{}],"minecraft:can_place_on":{blocks:"a"}}}}]}},{components:{"minecraft:can_break":{predicates:[{blocks:"a"}]},can_place_on:{predicates:[{blocks:["a","b"]}]}}}]}`);
    expect(stripEmptyingPredicates(items)).toBe(true);
    expect(items).toEqual(snbt(`{Items:[{components:{"minecraft:container":[{item:{components:{"minecraft:can_place_on":{blocks:"a"}}}}]}},{components:{"minecraft:can_break":{predicates:[{blocks:"a"}]}}}]}`));
    expect(stripEmptyingPredicates(items)).toBe(false);
  });

  it("finds the stack of a Java slot in each Bedrock block entity", () => {
    const at = (be: string, slot?: number) => child(blockEntityItem(snbt(be), slot), "Name")?.value;
    expect(at(`{id:"Chest",Items:[{Slot:3b,Name:"a"}]}`, 3)).toBe("a");
    expect(at(`{id:"Chest",Items:[{Slot:3b,Name:"a"}]}`, 0)).toBeUndefined();
    expect(at(`{id:"BrewingStand",Items:[{Slot:0b,Name:"a"},{Slot:1b,Name:"b"}]}`, 0)).toBe("b");
    expect(at(`{id:"Shelf",Items:[{Name:""},{Name:"b"},{Name:""}]}`, 1)).toBe("b");
    expect(at(`{id:"Campfire",Item2:{Name:"b"}}`, 1)).toBe("b");
    expect(at(`{id:"Lectern",book:{Name:"b"}}`)).toBe("b");
  });

  it("writes what has a place on the stack and tells when some data has none", () => {
    const components = (size: number) => snbt(`{"minecraft:custom_data":{a:"${"x".repeat(size)}"}}`);
    for (const name of ["minecraft:stick", "minecraft:iron_sword"]) {
      const item = snbt(`{Name:"${name}"}`);
      expect(restoreItem(item, { unbreakable: true, name: "N", components: components(200_000) }, module)).toBe(false);
      expect(restoreItem(item, { canBreak: ["a"], nested: [[0, { name: "I" }]] }, module)).toBe(false);
      expect(item).toEqual(snbt(`{Name:"${name}",CanDestroy:["a"],tag:{display:{Name:"N"}${name === "minecraft:iron_sword" ? ",Unbreakable:1b" : ""}}}`));
      expect(restoreItem(item, { components: components(10) }, module)).toBe(true);
      expect(child(child(item, "tag"), "DynamicProperties") !== undefined).toBe(isSingleStack(name));
    }
    expect(restoreItem(snbt(`{Name:""}`), { name: "N" }, module)).toBe(false);
    expect(restoreItem(undefined, { name: "N" }, module)).toBe(false);
  });

  it("reports the data again when the converted world has no such stack", () => {
    const report = emptyPlacedItemReport();
    const chunk = nbt.compound({ DataVersion: nbt.int(5023), block_entities: nbt.list("compound", [snbt(chest(`{Slot:2b,id:"minecraft:stick",count:1,components:{"minecraft:custom_data":{a:1},"minecraft:can_break":[{blocks:"dirt"},{blocks:"stone"}],"minecraft:food":{}}}`))]) });
    const restores = placedItemsInChunk(chunk, "minecraft:overworld", undefined, report, mappings);
    expect(restores).toMatchObject([{ dimension: "minecraft:overworld", pos: [1, 2, 3], slot: 2, item: { canBreak: ["minecraft:dirt", "minecraft:stone"] } }]);
    expect(kinds(report)).toEqual([["dropped", ["minecraft:food"]]]);
    restores[0]!.lost();
    expect(kinds(report)).toEqual([["dropped", ["minecraft:food"]], ["custom_data", ["minecraft:custom_data"]], ["adventure", ["minecraft:can_break"]]]);
  });
});

it("shows placed item losses with the container, slot and a stable code (#842)", () => {
  const placedItems = inspect([
    chest(`{Slot:0b,id:"minecraft:stick",count:1,components:{"minecraft:custom_model_data":{floats:[1f]},"minecraft:item_model":"a:b","minecraft:custom_name":{translate:"a"},"minecraft:can_break":{blocks:"#minecraft:dirt"}}},{Slot:1b,id:"minecraft:stick",count:1,components:{"a:b":1}},{Slot:2b,id:"minecraft:stick",Count:1b,tag:{Variant:1}}`),
    `{id:"minecraft:lectern",x:4,y:5,z:6,Book:{id:"minecraft:written_book",count:1,components:{"minecraft:written_book_content":{pages:[{raw:{text:"a",click_event:{action:"run_command",command:"x"}}}]}}}}`,
  ]);
  const report: ConvertReport = {
    scores: { objectives: 0, participants: 0, skipped: [] }, storage: { entries: 0, errors: [] }, entities: { scheduled: 0, skipped: [], fields: [] },
    datapacks: { functions: 0, omitted: [], nativeLines: { delegated: 0, undelegated: 0 }, diagnostics: [] }, placedItems,
  };
  const warnings = collectWarnings(report);
  expect(warnings.map(w => [w.code, w.severity]).sort()).toEqual([
    ["ITEM_ADVENTURE_LOST", "action"], ["ITEM_APPEARANCE_LOST", "caution"], ["ITEM_BOOK_CLICK_LOST", "action"], ["ITEM_CUSTOM_DATA_LOST", "action"],
    ["ITEM_DATA_LOST", "caution"], ["ITEM_DATA_UNVERIFIED", "caution"], ["ITEM_TEXT_CHANGED", "caution"],
  ]);
  for (const w of warnings) { expect(w.area).toBe("item"); expect(isJapanese(w.message)).toBe(true); expect(isJapanese(w.remedy)).toBe(true); }
  const ctx = { converterVersion: "test", chunkerVersion: "1.21.0", mappingJavaVersion: "26.3" };
  const markdown = renderMarkdownReport(report, warnings, ctx);
  expect(markdown).toMatch(/\| minecraft:overworld \(1, 2, 3\) の minecraft:chest スロット 2 \| `minecraft:stick の Variant` \| [^|]+ \| [^|]+ \| ITEM_CUSTOM_DATA_LOST \|/);
  expect(markdown).toContain("| minecraft:overworld (4, 5, 6) の minecraft:lectern | `minecraft:written_book の minecraft:written_book_content.pages` |");
  expect(markdown).toContain("置かれたアイテム");
  expect(markdown).not.toContain("UNCLASSIFIED");
  expect(describeScope(report, ctx).processed).toContain("容器・書見台 2 個に置かれたアイテム 4 個のデータを調べた（失われる・変わる・未確認の指摘 7 件）");
});
