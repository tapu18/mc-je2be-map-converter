import { nbt, parseSnbt, type NbtCompound } from "@je2be/core";
import { describe, expect, it } from "vitest";
import { collectWarnings, describeScope, isJapanese, renderMarkdownReport } from "./convert-report.ts";
import type { ConvertReport } from "./convert.ts";
import { emptyPlacedItemReport, placedItemsInChunk, type PlacedItemReport } from "./placed-items.ts";

const snbt = (text: string) => parseSnbt(text) as NbtCompound;
function inspect(blockEntities: string[], dataVersion = 5023): PlacedItemReport {
  const report = emptyPlacedItemReport();
  const chunk = nbt.compound({ DataVersion: nbt.int(dataVersion), block_entities: nbt.list("compound", blockEntities.map(snbt)) });
  placedItemsInChunk(chunk, "minecraft:overworld", undefined, report);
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

  it("merges the same stack in several slots and separates different data", () => {
    const key = (slot: number, data: string) => `{Slot:${slot}b,id:"minecraft:stick",count:1,components:{"minecraft:custom_data":${data},"minecraft:unbreakable":{}}}`;
    expect(inspect([chest([key(0, "{a:1}"), key(4, "{a:2}")].join(","))])).toEqual({ containers: 1, items: 2, issues: [
      { kind: "custom_data", dimension: "minecraft:overworld", pos: [1, 2, 3], container: "minecraft:chest", slots: [0, 4], item: "minecraft:stick", fields: ["minecraft:custom_data"] },
      { kind: "dropped", dimension: "minecraft:overworld", pos: [1, 2, 3], container: "minecraft:chest", slots: [0, 4], item: "minecraft:stick", fields: ["minecraft:unbreakable"] },
    ] });
  });

  it("tells the adventure predicates that empty the container from those that are lost", () => {
    const field = "minecraft:can_break";
    expect(component(`"${field}":{blocks:["minecraft:dirt","minecraft:stone"]}`)).toEqual([["adventure", [field]]]);
    expect(component(`"${field}":[{blocks:"minecraft:dirt"},{blocks:"minecraft:stone"}]`)).toEqual([["emptied", [field]]]);
    expect(component(`"${field}":{predicates:[{blocks:"minecraft:dirt"},{blocks:"minecraft:stone"}]}`, 4189)).toEqual([]);
    expect(component(`"${field}":{predicates:[{blocks:["minecraft:dirt","minecraft:stone"]}]}`, 4189)).toEqual([["emptied", [field]]]);
    expect(component(`"${field}":{predicates:[{blocks:"#minecraft:logs"}]}`, 4189)).toEqual([["adventure", [field]]]);
    expect(component(`"${field}":{predicates:[{blocks:"minecraft:oak_log",state:{axis:"x"}}]}`, 4189)).toEqual([["adventure", [`${field}（ブロック ID 以外の条件）`]]]);
  });

  it("treats unknown tag keys as the map's own data and unknown components as unverified", () => {
    expect(tag("resource:1b,number:2,CustomModelData:5,HideFlags:1")).toEqual([["custom_data", ["resource", "number", "CustomModelData"]], ["dropped", ["HideFlags"]]]);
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
    expect(inspect([chest(`{Slot:5b,id:"minecraft:shulker_box",count:1,components:{"minecraft:container":[{slot:0,item:{id:"minecraft:bundle",count:1,components:{"minecraft:bundle_contents":[{id:"minecraft:stick",count:1,components:{"minecraft:custom_data":{a:1}}}]}}}]}}`)]).issues)
      .toMatchObject([{ kind: "custom_data", slots: [5], item: "minecraft:stick", within: ["minecraft:shulker_box", "minecraft:bundle"] }]);
    expect(tag(`BlockEntityTag:{Items:[{Slot:0b,id:"minecraft:stick",Count:1b,tag:{k:1}}]}`, "shulker_box")).toEqual([["custom_data", ["k"]]]);
  });
});

it("shows placed item losses with the container, slot and a stable code (#842)", () => {
  const placedItems = inspect([
    chest(`{Slot:0b,id:"minecraft:stick",count:1,components:{"minecraft:custom_data":{a:1},"minecraft:item_model":"a:b","minecraft:custom_name":{translate:"a"},"minecraft:can_break":{blocks:"minecraft:dirt"}}},{Slot:1b,id:"minecraft:stick",count:1,components:{"minecraft:can_break":[{},{}],"a:b":1}}`),
    `{id:"minecraft:lectern",x:4,y:5,z:6,Book:{id:"minecraft:written_book",count:1,components:{"minecraft:written_book_content":{pages:[{raw:{text:"a",click_event:{action:"run_command",command:"x"}}}]}}}}`,
  ]);
  const report: ConvertReport = {
    scores: { objectives: 0, participants: 0, skipped: [] }, storage: { entries: 0, errors: [] }, entities: { scheduled: 0, skipped: [], fields: [] },
    datapacks: { functions: 0, omitted: [], nativeLines: { delegated: 0, undelegated: 0 }, diagnostics: [] }, placedItems,
  };
  const warnings = collectWarnings(report);
  expect(warnings.map(w => [w.code, w.severity]).sort()).toEqual([
    ["ITEM_ADVENTURE_LOST", "action"], ["ITEM_BOOK_CLICK_LOST", "action"], ["ITEM_CONTAINER_EMPTIED", "action"], ["ITEM_CUSTOM_DATA_LOST", "action"],
    ["ITEM_DATA_LOST", "caution"], ["ITEM_DATA_UNVERIFIED", "caution"], ["ITEM_TEXT_CHANGED", "caution"],
  ]);
  for (const w of warnings) { expect(w.area).toBe("item"); expect(isJapanese(w.message)).toBe(true); expect(isJapanese(w.remedy)).toBe(true); }
  const ctx = { converterVersion: "test", chunkerVersion: "1.21.0", mappingJavaVersion: "26.3" };
  const markdown = renderMarkdownReport(report, warnings, ctx);
  expect(markdown).toMatch(/\| minecraft:overworld \(1, 2, 3\) の minecraft:chest スロット 0 \| `minecraft:stick の minecraft:custom_data` \| [^|]+ \| [^|]+ \| ITEM_CUSTOM_DATA_LOST \|/);
  expect(markdown).toContain("| minecraft:overworld (4, 5, 6) の minecraft:lectern | `minecraft:written_book の minecraft:written_book_content.pages` |");
  expect(markdown).toContain("置かれたアイテム");
  expect(markdown).not.toContain("UNCLASSIFIED");
  expect(describeScope(report, ctx).processed).toContain("容器・書見台 2 個に置かれたアイテム 3 個のデータを調べた（失われる・変わる・未確認の指摘 7 件）");
});
