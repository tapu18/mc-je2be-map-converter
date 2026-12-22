// #842・#852・#906: Java が保存した容器・書見台・額縁のアイテムを、変換後に BDS が保存したデータと、変換レポートの警告に照合する。
// Chunker が落とすデータは変換器が書き足す。
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { blockEntities, child, joinLore, nbtToPlain, parseSnbt, readNbt, savedLoreLine, serializeStorage, type NbtCompound } from "@je2be/core";
import { collectWarnings, convertWorld, javaGrammarSources, JavaWorld, setupJavaGrammar, type PlacedItemIssueKind } from "@je2be/converter";
import { rewriteResources } from "../../packages/bridge/src/rewrite-resources.ts";
import { readSavedStructure } from "../../packages/bridge/src/saved-structure.ts";
import servers from "../../tools/servers.json" with { type: "json" };

interface Case {
  name: string;
  /** Java のアイテム ID（minecraft: なし）と、components または旧 tag の中身 */
  item: string;
  data: string;
  /** BDS が保存したアイテムの tag など */
  bedrock: Record<string, unknown>;
  /** 変換レポートの指摘 */
  issues?: PlacedItemIssueKind[];
}
type Plain = Record<string, unknown> & { x: number; y: number; z: number };

const page = (text: string) => ({ photoname: "", text });
const book = (...pages: string[]) => ({ tag: { author: "A", title: "T", pages: pages.map(page) } });
const sword = { tag: { Damage: 0 } };
const none = {};
const components = (snbt: string) => parseSnbt(snbt) as NbtCompound;
/** 積み重なるアイテムは説明に、重ならないアイテムは動的プロパティに、ランタイムが読む成分を持つ（#981） */
const inLore = (snbt: string, lines: string[] = []) => ({ Lore: joinLore(lines, components(snbt)).map(savedLoreLine) });
const inProperty = (snbt: string) => ({ DynamicProperties: { module: { "je2be:item_components": serializeStorage(components(snbt)) } } });
const customData = (snbt: string) => `{"minecraft:custom_data":${snbt}}`;
/** BDS は石と土の旧 ID が持つ種類もまとめて保存する。`setCanDestroy` でも同じ。シュルカーボックスの中身は読み込まず、書いたまま残す */
const dirt = ["minecraft:coarse_dirt", "minecraft:dirt"];
const dirtAndStone = [...dirt, ...["andesite", "diorite", "granite", "polished_andesite", "polished_diorite", "polished_granite", "stone"].map(id => `minecraft:${id}`)].sort();

/** 1.21.5 以降の書き方（テキストは SNBT） */
const modern: Case[] = [
  { name: "custom_name", item: "stick", data: `"minecraft:custom_name":{text:"Key",color:"red"}`, bedrock: { tag: { display: { Name: "§cKey" } } } },
  { name: "lore", item: "stick", data: `"minecraft:lore":[{text:"L1",color:"gold"},"L2"]`, bedrock: { tag: { display: { Lore: ["§6L1", "L2"] } } } },
  { name: "hex color", item: "stick", data: `"minecraft:custom_name":{text:"hex",color:"#0033cc"}`, bedrock: { tag: { display: { Name: "§1hex" } } }, issues: ["text"] },
  { name: "translated name", item: "stick", data: `"minecraft:custom_name":{translate:"item.minecraft.apple"}`, bedrock: { tag: { display: { Name: "item.minecraft.apple" } } }, issues: ["text"] },
  { name: "item_name", item: "stick", data: `"minecraft:item_name":"N","minecraft:enchantment_glint_override":true`,
    bedrock: { tag: { display: { Name: "N", ...inLore(`{"minecraft:item_name":"N","minecraft:enchantment_glint_override":1b}`) } } }, issues: ["appearance"] },
  { name: "custom_data", item: "stick", data: `"minecraft:custom_data":{key:1b}`, bedrock: { tag: { display: inLore(customData("{key:1b}")) } } },
  { name: "custom_data of a sword", item: "iron_sword", data: `"minecraft:custom_data":{key:1b},"minecraft:lore":["L"]`, bedrock: { tag: { Damage: 0, display: { Lore: ["L"] }, ...inProperty(customData("{key:1b}")) } } },
  { name: "custom_model_data", item: "stick", data: `"minecraft:custom_model_data":{floats:[5.0f]}`, bedrock: { tag: { display: inLore(`{"minecraft:custom_model_data":{floats:[5.0f]}}`) } }, issues: ["appearance"] },
  { name: "item_model", item: "stick", data: `"minecraft:item_model":"minecraft:apple"`, bedrock: none, issues: ["dropped"] },
  { name: "can_place_on", item: "stone", data: `"minecraft:can_place_on":[{blocks:"minecraft:dirt"}]`, bedrock: { CanPlaceOn: dirt } },
  { name: "can_break with one predicate", item: "iron_pickaxe", data: `"minecraft:can_break":[{blocks:["minecraft:dirt","minecraft:stone"]}]`, bedrock: { CanDestroy: dirtAndStone, ...sword } },
  { name: "can_break with two predicates", item: "iron_pickaxe", data: `"minecraft:can_break":[{blocks:"minecraft:dirt"},{blocks:"minecraft:stone"}]`, bedrock: { CanDestroy: dirtAndStone, ...sword } },
  { name: "can_break with a block and a tag", item: "iron_pickaxe", data: `"minecraft:can_break":[{blocks:"minecraft:dirt"},{blocks:"#minecraft:logs"}]`, bedrock: sword, issues: ["adventure"] },
  { name: "enchantments", item: "iron_sword", data: `"minecraft:enchantments":{"minecraft:sharpness":3,"minecraft:sweeping_edge":2}`, bedrock: { tag: { Damage: 0, ench: [{ id: 9, lvl: 3 }] } }, issues: ["dropped"] },
  { name: "stored_enchantments", item: "enchanted_book", data: `"minecraft:stored_enchantments":{"minecraft:mending":1}`, bedrock: { tag: { ench: [{ id: 26, lvl: 1 }] } } },
  { name: "unbreakable", item: "iron_sword", data: `"minecraft:unbreakable":{}`, bedrock: { tag: { Damage: 0, Unbreakable: 1 } } },
  { name: "damage", item: "iron_sword", data: `"minecraft:damage":10`, bedrock: { tag: { Damage: 10 } } },
  { name: "food", item: "stick", data: `"minecraft:food":{nutrition:4,saturation:1.0f}`, bedrock: none, issues: ["dropped"] },
  { name: "potion", item: "potion", data: `"minecraft:potion_contents":{potion:"minecraft:swiftness"}`, bedrock: { Damage: 14 } },
  { name: "custom potion", item: "potion", data: `"minecraft:potion_contents":{custom_color:255,custom_effects:[{id:"minecraft:speed",duration:100}]}`, bedrock: none, issues: ["dropped"] },
  { name: "suspicious stew", item: "suspicious_stew", data: `"minecraft:suspicious_stew_effects":[{id:"minecraft:poison",duration:100}]`, bedrock: none, issues: ["dropped"] },
  { name: "nested custom_data", item: "shulker_box", data: `"minecraft:container":[{slot:2,item:{id:"minecraft:stick",count:1,components:{"minecraft:custom_name":"In","minecraft:custom_data":{k:1b}}}}]`,
    bedrock: { Name: "minecraft:undyed_shulker_box", tag: { Items: [{ Count: 1, Damage: 0, Name: "minecraft:stick", Slot: 2, tag: { display: { Name: "In", ...inLore(customData("{k:1b}")) } } }] } } },
  { name: "bundled custom_data", item: "bundle", data: `"minecraft:bundle_contents":[{id:"minecraft:stick",count:1,components:{"minecraft:custom_data":{k:1b}}},{id:"minecraft:apple",count:1,components:{"minecraft:custom_data":{k:2b}}}]`, bedrock: { tag: { storage_item_component_content: [
    { Count: 1, Damage: 0, Name: "minecraft:stick", Slot: 0, tag: { display: inLore(customData("{k:1b}")) } }, { Count: 1, Damage: 0, Name: "minecraft:apple", Slot: 1, tag: { display: inLore(customData("{k:2b}")) } }] } } },
  { name: "writable book", item: "writable_book", data: `"minecraft:writable_book_content":{pages:[{raw:"hello"}]}`, bedrock: { tag: { pages: [page("hello")] } } },
  { name: "book", item: "written_book", data: `"minecraft:written_book_content":{title:{raw:"T"},author:"A",pages:[{raw:"p1"},{raw:{text:"a",extra:[{text:"b",color:"blue"}]}}]}`, bedrock: book("p1", "a§9b") },
  { name: "book with a click", item: "written_book", data: `"minecraft:written_book_content":{title:{raw:"T"},author:"A",pages:[{raw:{text:"go",click_event:{action:"run_command",command:"/say hi"}}}]}`, bedrock: book("go"), issues: ["book_click"] },
  { name: "book with a score", item: "written_book", data: `"minecraft:written_book_content":{title:{raw:"T"},author:"A",generation:1,pages:[{raw:{score:{name:"#x",objective:"o"}}}]}`, bedrock: book(""), issues: ["dropped", "text"] },
];
/** 1.20.5〜1.21.4 の書き方（テキストは JSON の文字列） */
const jsonComponents: Case[] = [
  { name: "custom_name", item: "stick", data: `"minecraft:custom_name":'{"text":"Key","color":"red"}'`, bedrock: { tag: { display: { Name: "§cKey" } } } },
  { name: "custom_data", item: "stick", data: `"minecraft:custom_data":{key:1b}`, bedrock: { tag: { display: inLore(customData("{key:1b}")) } } },
  { name: "custom_model_data", item: "iron_sword", data: `"minecraft:custom_model_data":{floats:[5.0f]}`, bedrock: { tag: { Damage: 0, ...inProperty(`{"minecraft:custom_model_data":{floats:[5.0f]}}`) } }, issues: ["appearance"] },
  { name: "can_break with one block", item: "iron_pickaxe", data: `"minecraft:can_break":{predicates:[{blocks:"minecraft:dirt"}]}`, bedrock: { CanDestroy: dirt, ...sword } },
  { name: "can_break with a block tag", item: "iron_pickaxe", data: `"minecraft:can_break":{predicates:[{blocks:"#minecraft:logs"}]}`, bedrock: sword, issues: ["adventure"] },
  { name: "can_break with two blocks in a predicate", item: "iron_pickaxe", data: `"minecraft:can_break":{predicates:[{blocks:["minecraft:dirt","minecraft:stone"]}]}`, bedrock: { CanDestroy: dirtAndStone, ...sword } },
  { name: "nested can_place_on with two blocks", item: "shulker_box", data: `"minecraft:container":[{slot:0,item:{id:"minecraft:stone",count:1,components:{"minecraft:can_place_on":{predicates:[{blocks:["minecraft:dirt","minecraft:stone"]}]}}}}]`,
    bedrock: { Name: "minecraft:undyed_shulker_box", tag: { Items: [{ CanPlaceOn: ["minecraft:dirt", "minecraft:stone"], Count: 1, Damage: 0, Name: "minecraft:stone", Slot: 0 }] } } },
  { name: "enchantments", item: "iron_sword", data: `"minecraft:enchantments":{levels:{"minecraft:sharpness":3}}`, bedrock: { tag: { Damage: 0, ench: [{ id: 9, lvl: 3 }] } } },
  { name: "unbreakable", item: "iron_sword", data: `"minecraft:unbreakable":{}`, bedrock: { tag: { Damage: 0, Unbreakable: 1 } } },
  { name: "book with a click", item: "written_book", data: `"minecraft:written_book_content":{title:{raw:"T"},author:"A",pages:[{raw:'{"text":"go","clickEvent":{"action":"run_command","value":"/say hi"}}'}]}`, bedrock: book("go"), issues: ["book_click"] },
];
/** 1.20.4 以前の旧 tag */
const oldTags: Case[] = [
  { name: "name and lore", item: "stick", data: `display:{Name:'{"text":"Key","color":"red"}',Lore:['"L"']}`, bedrock: { tag: { display: { Name: "§cKey", Lore: ["L"] } } } },
  { name: "custom key", item: "stick", data: "resource:1b", bedrock: { tag: { display: inLore(customData("{resource:1b}")) } } },
  { name: "custom key of a sword", item: "iron_sword", data: "resource:1b,display:{Name:'\"N\"'}", bedrock: { tag: { Damage: 0, display: { Name: "N" }, ...inProperty(customData("{resource:1b}")) } } },
  { name: "CustomModelData", item: "stick", data: "CustomModelData:5", bedrock: { tag: { display: inLore(`{"minecraft:custom_model_data":{floats:[5.0f]}}`) } }, issues: ["appearance"] },
  { name: "CanDestroy", item: "iron_pickaxe", data: `CanDestroy:["minecraft:dirt"]`, bedrock: { CanDestroy: dirt, ...sword } },
  { name: "CanDestroy with a state and a tag", item: "iron_pickaxe", data: `CanDestroy:["minecraft:oak_log[axis=x]","#minecraft:logs"]`, bedrock: sword, issues: ["adventure"] },
  { name: "Enchantments", item: "iron_sword", data: `Enchantments:[{id:"minecraft:sharpness",lvl:3s},{id:"minecraft:sweeping",lvl:2s}]`, bedrock: { tag: { Damage: 0, ench: [{ id: 9, lvl: 3 }] } }, issues: ["dropped"] },
  { name: "Unbreakable", item: "iron_sword", data: "Unbreakable:1b", bedrock: { tag: { Damage: 0, Unbreakable: 1 } } },
  { name: "Potion", item: "potion", data: `Potion:"minecraft:swiftness"`, bedrock: { Damage: 14 } },
  { name: "nested custom key", item: "shulker_box", data: `BlockEntityTag:{Items:[{Slot:2b,id:"minecraft:stick",Count:1b,tag:{k:1b}}]}`,
    bedrock: { Name: "minecraft:undyed_shulker_box", tag: { Items: [{ Count: 1, Damage: 0, Name: "minecraft:stick", Slot: 2, tag: { display: inLore(customData("{k:1b}")) } }] } } },
  { name: "book with a click", item: "written_book", data: `title:"T",author:"A",pages:['{"text":"go","clickEvent":{"action":"run_command","value":"/say hi"}}']`, bedrock: book("go"), issues: ["book_click"] },
];

const blocks = ["chest", "trapped_chest", "shulker_box", "dispenser", "dropper", "hopper", "furnace", "blast_furnace", "smoker"];
const clickBook = (cases: Case[]) => cases.find(entry => entry.name === "book with a click")!;

// 額縁はたると同じアイテムを入れて並べ、容器と同じ期待値に照合する。
it.each([
  { version: servers.java.version, cases: modern, extraBlocks: ["crafter", "oak_shelf", "copper_chest", "brewing_stand"] },
  { version: "1.21.4", cases: jsonComponents, extraBlocks: ["crafter"] },
  { version: "1.20.4", cases: oldTags, extraBlocks: [] },
])("matches the items of placed containers from Java $version with BDS and the report", async ({ version, cases, extraBlocks }) => {
  const work = mkdtempSync(join(tmpdir(), "je2be-container-items-"));
  const latest = version === servers.java.version;
  const old = version === "1.20.4";
  const stack = (item: string, data = "", slot?: number) =>
    `{${slot === undefined ? "" : `Slot:${slot}b,`}id:"minecraft:${item}",${old ? "Count:1b" : "count:1"}${data && `,${old ? "tag" : "components"}:{${data}}`}}`;
  const key = cases.find(entry => entry.name === "custom_data" || entry.name === "custom key")!;
  const containers = [...blocks, ...extraBlocks];
  // z=2・4 は成分ごとのタル（同じ容器にリンゴも入れる）、z=6 は容器の種類ごと、z=8 は書見台など。
  const at = (index: number) => ({ x: 1 + index % 14, z: 2 + 2 * Math.floor(index / 14) });
  try {
    const runtime = latest ? undefined : await setupJavaGrammar(javaGrammarSources().find(source => source.version === version)!);
    const java = await JavaServer.start({ ...(runtime && { runtime }), forceload: [0, 0, 15, 15] });
    try {
      const set = async (x: number, z: number, block: string) => {
        const command = `setblock ${x} -60 ${z} minecraft:${block}`;
        expect(await java.exec(command), command).toMatch(/Changed the block/);
      };
      for (const [index, { item, data }] of cases.entries()) {
        const { x, z } = at(index);
        await set(x, z, `barrel{Items:[${stack(item, data, 0)},${stack("apple", "", 1)}]}`);
        // たるの上の面に、同じアイテムを入れた額縁を付ける（#852）。
        const frame = `summon minecraft:${index % 2 ? "glow_item_frame" : "item_frame"} ${x} -59 ${z} {${latest ? `block_pos:[I;${x},-59,${z}],` : ""}Facing:1b,Item:${stack(item, data)}}`;
        expect(await java.exec(frame), frame).toMatch(/Summoned/);
      }
      for (const [index, block] of containers.entries()) await set(1 + index, 6, `${block}{Items:[${stack(key.item, key.data, 0)}]}`);
      const click = clickBook(cases);
      await set(1, 8, `lectern[facing=east,has_book=true]{Book:${stack(click.item, click.data)}}`);
      await set(2, 8, `decorated_pot{item:${stack(key.item, key.data)}}`);
      await set(3, 8, `lectern[has_book=true]{Book:${stack("writable_book", old ? 'pages:["a","b"]' : '"minecraft:writable_book_content":{pages:[{raw:"a"},{raw:"b"}]}')},Page:1}`);
      await set(4, 8, `barrel{${old ? 'Lock:"key"' : 'lock:{items:"minecraft:stick"}'}}`);
      expect(await java.exec(`summon minecraft:item_frame 7 -60 8 {${latest ? "block_pos:[I;7,-60,8]," : ""}Facing:1b}`)).toMatch(/Summoned/);
      await set(8, 8, `jukebox[has_record=true]{RecordItem:${stack("music_disc_cat", key.data)}}`);
      // 火がついていると、焼けた肉が落ちてなくなる。
      await set(9, 8, `campfire[lit=false]{Items:[${stack("beef", key.data, 1)}]}`);
      await set(10, 8, `chiseled_bookshelf[slot_1_occupied=true]{Items:[${stack("book", key.data, 1)}]}`);
      await set(5, 8, `decorated_pot{LootTable:"minecraft:chests/simple_dungeon"}`);
    } finally {
      await java.stop();
    }

    // Java が試験のデータを保存していることを確かめる。書き方を誤ると、Chunker の欠落と見分けがつかない。
    const source = new JavaWorld(java.worldDirectory);
    const saved = new Map([...source.chunks("minecraft:overworld")].flatMap(chunk => blockEntities(chunk)).map(be => {
      const plain = nbtToPlain(be) as Plain;
      return [`${plain.x},${plain.z}`, plain] as const;
    }));
    for (const [index, { name }] of cases.entries()) {
      const { x, z } = at(index);
      const [stored] = saved.get(`${x},${z}`)!.Items as Record<string, unknown>[];
      expect(Object.keys((stored![old ? "tag" : "components"] ?? {}) as object), name).not.toHaveLength(0);
    }
    // 額縁も同じデータを持つ。最後の 1 個は、中身のない比較用。
    const javaFrames = [...source.entities("minecraft:overworld", false)].map(entity => nbtToPlain(entity) as Record<string, unknown>).filter(entity => String(entity.id).endsWith("item_frame"));
    expect(javaFrames).toHaveLength(cases.length + 1);
    for (const [index, { name }] of cases.entries()) {
      const { x, z } = at(index);
      const { Slot: _slot, ...item } = (saved.get(`${x},${z}`)!.Items as Record<string, unknown>[])[0]!;
      expect(javaFrames.find(({ Pos }) => Math.floor((Pos as number[])[0]!) === x && Math.floor((Pos as number[])[2]!) === z)?.Item, name).toEqual(item);
    }

    const output = join(work, "converted");
    const report = convertWorld(source.dir, output, {
      java: paths.java, chunkerJar: join(paths.servers, "tools", `chunker-cli-${servers.chunker.version}.jar`), rewrite: await rewriteResources(),
    });

    const module = (JSON.parse(readFileSync(join(output, "behavior_packs", "je2be_init", "manifest.json"), "utf8")) as { modules: { type: string; uuid: string }[] }).modules.find(({ type }) => type === "script")!.uuid;
    const bds = await BedrockServer.start({ world: output, tickingArea: [0, 0, 15, 15] });
    const frameBlocks = new Map<string, string>();
    try {
      for (const [from, to] of [[[1, -59, 2], [14, -59, 4]], [[7, -60, 8], [7, -60, 8]]]) {
        const blocks = await bds.request<{ pos: number[]; type: string }[]>("blocks", { from, to });
        expect(blocks.ok).toBe(true);
        for (const { pos, type } of blocks.result!) frameBlocks.set(`${pos[0]},${pos[2]}`, type);
      }
      expect((await bds.exec("structure save je2be:container_items 0 -60 0 15 -59 15 false disk true")).result?.successCount).toBe(1);
    } finally {
      await bds.stop();
    }
    const structure = child(readNbt(readSavedStructure(join(paths.bedrockServer, "worlds", "je2be-test", "db"), "je2be:container_items"), "bedrock").tag, "structure");
    const data = child(child(child(structure, "palette"), "default"), "block_position_data");
    if (data?.type !== "compound") throw new Error("missing structure block positions");
    const bedrock = new Map([...data.value.values()].map(entry => {
      const plain = nbtToPlain(child(entry, "block_entity_data")!) as Plain;
      return [plain.y === -60 ? `${plain.x},${plain.z}` : `frame ${plain.x},${plain.z}`, plain] as const;
    }));
    const normalize = (saved: unknown): Record<string, unknown> => {
      const { WasPickedUp: _picked, Block: _block, tag, ...item } = JSON.parse(JSON.stringify(saved).replaceAll(module, "module")) as Record<string, unknown> & { tag?: { Items?: unknown[] } };
      for (const key of ["CanDestroy", "CanPlaceOn"]) if (Array.isArray(item[key])) (item[key] as string[]).sort();
      return { ...item, ...(tag && { tag: { ...tag, ...(tag.Items && { Items: tag.Items.map(normalize) }) } }) };
    };
    const issuesAt = (x: number, z: number) => report.placedItems!.issues.filter(issue => issue.pos[0] === x && issue.pos[2] === z);

    for (const [index, { name, item, bedrock: expected, issues = [] }] of cases.entries()) {
      const { x, z } = at(index);
      const items = (bedrock.get(`${x},${z}`)!.Items as Record<string, unknown>[]).map(normalize);
      expect(items, name).toEqual([
        { Name: `minecraft:${item}`, Count: 1, Damage: 0, Slot: 0, ...expected },
        { Name: "minecraft:apple", Count: 1, Damage: 0, Slot: 1 },
      ]);
      expect(issuesAt(x, z).map(issue => issue.kind).sort(), name).toEqual([...issues].sort());
      // 額縁の中身も容器と同じように変わる。
      const frame = bedrock.get(`frame ${x},${z}`);
      expect(frameBlocks.get(`${x},${z}`), name).toBe(`minecraft:${index % 2 ? "glow_frame" : "frame"}`);
      expect(normalize(frame!.Item), name).toEqual({ Name: `minecraft:${item}`, Count: 1, Damage: 0, ...expected });
      const frameIssues = report.entities.frameItems!.issues.filter(issue => issue.pos[0] === x && issue.pos[2] === z);
      expect(frameIssues.map(issue => issue.kind).sort(), name).toEqual([...issues].sort());
      for (const issue of frameIssues) expect(issue, name).toMatchObject({ pos: [x, -59, z], container: `minecraft:${index % 2 ? "glow_item_frame" : "item_frame"}` });
    }
    expect(frameBlocks.get("7,8")).toBe("minecraft:frame");
    expect(report.entities.frameItems).toMatchObject({ containers: cases.length, items: cases.length });
    // 容器の種類が違っても、独自データは同じように残る。
    for (const [index, block] of containers.entries()) {
      const items = (bedrock.get(`${1 + index},6`)!.Items as Record<string, unknown>[]).filter(item => item.Name);
      expect(items.map(normalize), block).toEqual([expect.objectContaining({ Name: "minecraft:stick", Count: 1, ...key.bedrock })]);
      expect(issuesAt(1 + index, 6), block).toEqual([]);
    }
    expect(bedrock.get("1,8")).toMatchObject({ hasBook: 1, book: { Name: "minecraft:written_book", ...book("go") } });
    expect(issuesAt(1, 8)).toMatchObject([{ kind: "book_click", container: "minecraft:lectern", item: "minecraft:written_book" }]);
    expect(bedrock.get("2,8")!.item).toMatchObject({ Name: "minecraft:stick", ...key.bedrock });
    const disc = normalize(bedrock.get("8,8")!.RecordItem);
    expect(disc).toMatchObject({ Name: "minecraft:music_disc_cat", tag: inProperty(customData(`{${old ? "resource" : "key"}:1b}`)) });
    expect(bedrock.get("9,8")!.Item2).toMatchObject({ Name: "minecraft:beef", ...key.bedrock });
    expect((bedrock.get("10,8")!.Items as unknown[])[1]).toMatchObject({ Name: "minecraft:book", ...key.bedrock });
    for (const x of [2, 8, 9, 10]) expect(issuesAt(x, 8), `${x}`).toEqual([]);
    // 書見台の 2 ページ目は最初の見開きとして移り、飾り壺のルートテーブルは変換器が補う（#952、saved-blocks.servers.test.ts）。
    // 容器の鍵もブロックには残らない。1.21.2 以降はランタイムが再現し（#1031）、以前の Lock は警告する（#1089）。
    expect(saved.get("3,8")).toMatchObject({ Page: 1 });
    expect(bedrock.get("3,8")).toMatchObject({ hasBook: 1, page: 0, totalPages: 2 });
    expect(saved.get("4,8")).toHaveProperty(old ? "Lock" : "lock");
    expect(Object.keys(bedrock.get("4,8")!).filter(field => field.toLowerCase() === "lock")).toEqual([]);
    expect(saved.get("5,8")).toHaveProperty("LootTable");
    expect(bedrock.get("5,8")).toMatchObject({ LootTable: "loot_tables/chests/simple_dungeon.json" });
    expect(report.savedBlocks).toEqual([{ kind: "lectern_page", dimension: "minecraft:overworld", pos: [3, -60, 8], block: "minecraft:lectern", detail: "2 ページ目" }]);

    const locks = report.commands?.containerLocks ?? [];
    expect(locks).toEqual(old ? [{ dimension: "minecraft:overworld", pos: [4, -60, 8], container: expect.any(String), reason: expect.stringContaining("1.21.1 以前の Lock") }] : []);
    const warnings = collectWarnings(report).filter(warning => warning.area === "item");
    expect(warnings).toHaveLength(report.placedItems!.issues.length + report.entities.frameItems!.issues.length + locks.length + report.savedBlocks!.length);
    expect(warnings.map(warning => warning.code)).not.toContain("UNCLASSIFIED");
    expect(warnings).toContainEqual(expect.objectContaining({ code: "ITEM_BOOK_CLICK_LOST", severity: "action", where: "minecraft:overworld (1, -60, 8) の minecraft:lectern" }));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
