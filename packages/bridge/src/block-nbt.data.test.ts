// Which block NBT the runtime accepts, with the fixed Java grammar (#889). The behavior itself is compared with Java in
// scenarios/datapack/container-nbt.json and scenarios/convert/container-nbt-chain.json.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  blockItemValueRejection, blockItemWarnings, blockNbtNeedsWritablePhase, CommandParser, compileMacroTemplate, evaluatesInRuntime, executeCommand, functionHostProfile, itemCommandWarnings, lootCommandRejection, lootCommandTable, macroLineWarnings, MappingLookup, nbt,
  movingBlockKey, movingBlockStates, normalizeCommandIR, prepareBlockPlacement, prepareItemBlocks, prepareMovingBlocks, RuntimeState, runtimeLineRejection, toCommandIR,
  type CommandTreeNode, type ExecutionHost, type RewriteContext,
} from "@je2be/core";
import { paths } from "./paths.ts";

describe.skipIf(!existsSync(paths.commandsReport) || !existsSync(paths.mappings))("block NBT", () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt", version: "26.3"});
  const mappings = new MappingLookup(JSON.parse(readFileSync(paths.mappings, "utf8")));
  const ctx: RewriteContext = {parser, mappings, blockDefaults: id => id === "minecraft:chest" ? {facing: "north", type: "single", waterlogged: "false"} : undefined};
  const parse = (line: string) => {
    const parsed = parser.parse(line);
    if (!parsed.ok) throw Error(`${line}: ${parsed.error.message}`);
    return toCommandIR(line, parsed.nodes);
  };
  const rejection = (line: string) => {
    const ir = parse(line);
    return runtimeLineRejection(ir, functionHostProfile, {mappings})?.error ?? blockItemValueRejection(ir, mappings);
  };

  it("accepts container item paths", () => {
    for (const line of [
      "data get block 0 0 0 Items", "data get block ~ ~ ~ Items[{id:\"minecraft:apple\",Slot:3b}].count 2",
      "data get block 0 0 0 Items[0].components.\"minecraft:custom_data\".deep.a[1]", "data get block 0 0 0 {Items:[{id:\"minecraft:apple\"}]}.Items[0]",
      'data get block 0 0 0 Items[0].components."minecraft:item_name"',
      "data merge block 0 0 0 {Items:[{Slot:0b,id:\"apple\",count:1}]}", "data remove block 0 0 0 Items[{Slot:1b}]",
      "data modify block 0 0 0 Items append from block 1 0 0 Items[0]", "data modify block 0 0 0 Items[0].id set string storage a:b c 1 2",
      "data modify block 0 0 0 Items[0].count set from entity @s Pos[0]", "data modify storage a:b c set from block 0 0 0 Items",
      // A whole component can be assigned without reading the old one.
      "data modify block 0 0 0 Items[0].components.\"minecraft:custom_name\" set value \"x\"",
    ]) {
      expect(rejection(line), line).toBeUndefined();
      expect(evaluatesInRuntime(parse(line)), line).toBe(true);
    }
    for (const line of [
      "execute if data block 0 0 0 Items[{id:\"minecraft:apple\"}] run say x", "execute unless data block 0 0 0 Items run say x",
      'execute if data block 0 0 0 Items[0].components{"minecraft:item_name":"Key"} run say x',
      "function a:b with block 0 0 0 Items[0].components.\"minecraft:custom_data\"", "function a:b with block 0 0 0",
      "execute if block 0 0 0 chest{Items:[{id:\"minecraft:apple\",Slot:3b}]} run say x", "execute if block 0 0 0 oak_sign{is_waxed:1b} run say x",
      "execute store result block 0 0 0 Items[0].Slot byte 1 run say x", "execute store success block 0 0 0 is_waxed byte 1 run say x",
    ]) expect(rejection(line), line).toBeUndefined();
  });

  it("gives no warning for item_name, which every stack keeps (#981)", () => {
    for (const line of ['give @s paper[item_name="Key"]', 'item replace block 0 0 0 container.0 with paper[item_name="Key"]']) {
      const ir = parse(line);
      expect(rejection(line), line).toBeUndefined();
      expect(itemCommandWarnings(ir), line).toEqual([]);
    }
  });

  it("writes items whose look or use differs and reports it like give (#1059)", () => {
    const warnings = (line: string) => {
      const ir = parse(line);
      prepareItemBlocks(ir, mappings);
      expect(rejection(line), line).toBeUndefined();
      return blockItemWarnings(ir);
    };
    const glint = "アイテムの見た目: minecraft:enchantment_glint_override の見た目は変わらず、条件で比べる値だけ残る";
    const item = '{Slot:0b,id:"minecraft:iron_sword",components:{"minecraft:enchantment_glint_override":1b,"minecraft:food":{nutrition:1,saturation:1f},"minecraft:can_break":{blocks:"stone"}}}';
    for (const line of [`data merge block 0 0 0 {Items:[${item},${item}]}`, `data modify block 0 0 0 Items append value ${item}`, `data modify block 0 0 0 Items set value [${item}]`]) {
      expect(warnings(line), line).toEqual([glint, "アイテムの効果: minecraft:food は BE で再現しない"]);
    }
    expect(warnings('data modify block 0 0 0 Items[0].components."minecraft:enchantment_glint_override" set value 1b')).toEqual([glint]);
    expect(warnings('data modify block 0 0 0 Items[0].components."minecraft:can_break" set value {blocks:"stone"}')).toEqual([]);
    expect(warnings('data modify block 0 0 0 Items[0].components."minecraft:enchantments" set value {"minecraft:sharpness":1}')).toEqual([]);
    expect(rejection('data merge block 0 0 0 {Items:[{id:"stone",components:{entity_data:{id:"pig"}}}]}')).toContain("minecraft:entity_data");

    const prepared = parse(`data modify block 0 0 0 Items append value ${item}`);
    prepareItemBlocks(prepared, mappings);
    expect(prepared.command!.nodes.at(-1)!.value).toMatchObject({bedrockBlocks: {"minecraft:stone": ["minecraft:stone"]}});
    const placed = parse(`setblock 0 0 0 chest{Items:[${item}]}`);
    expect(prepareBlockPlacement(placed, ctx)).toMatchObject({placement: {bedrockBlocks: {"minecraft:stone": ["minecraft:stone"]}}, warnings: [glint, expect.stringContaining("minecraft:food")]});
    const macro = compileMacroTemplate(parser, '$data modify block $(x) 0 0 Items append value {Slot:0b,id:"minecraft:iron_sword",components:{"minecraft:enchantment_glint_override":1b}}', "26.3");
    if (!macro.ok) throw Error(macro.reason);
    expect(macroLineWarnings(macro.ir)).toEqual([glint]);
  });

  it("reads the item_name projected by a container and matches it in a path filter", () => {
    const stack = nbt.compound({components: nbt.compound({"minecraft:item_name": nbt.string("Key")})});
    const state = new RuntimeState({
      entities: () => [],
      readBlock: () => undefined,
      readBlockNbt: () => nbt.compound({Items: nbt.list("compound", [stack])}),
    });
    const run = (line: string) => executeCommand(state, parse(line));
    expect(run('data get block 0 0 0 Items[0].components."minecraft:item_name"')).toMatchObject({success: true, result: 3});
    expect(run('execute if data block 0 0 0 Items[0].components{"minecraft:item_name":"Key"}')).toMatchObject({success: true, result: 1});
    expect(run('execute if data block 0 0 0 Items[0].components{"minecraft:item_name":"Other"}')).toMatchObject({success: false});
  });

  it("reads and writes the legacy Count of a container as a byte (#1617)", () => {
    const root = nbt.compound({Items: nbt.list("compound", [nbt.compound({id: nbt.string("minecraft:stone"), count: nbt.int(5)})])});
    const state = new RuntimeState({entities: () => [], readBlock: () => undefined, readBlockNbt: () => root, editBlockNbt: (_dimension, _position, edit) => edit(root)});
    const run = (line: string) => {
      const ir = parse(line);
      // Normalization marks the paths of packs for 1.20.4 and earlier.
      for (const {value} of ir.command!.nodes) if (value?.kind === "nbtPath") for (const node of value.path) if (node.kind === "key" && node.key === "count") node.legacyCount = true;
      return executeCommand(state, ir);
    };
    expect(run("data modify storage a:b n set from block 0 0 0 Items[0].count")).toMatchObject({success: true});
    expect(state.storage.get("a:b").value.get("n")).toEqual(nbt.byte(5));
    expect(run("data modify block 0 0 0 Items[0].count set from block 0 0 0 Items[0].count")).toMatchObject({success: false});
    expect(run("data modify block 0 0 0 Items[0].count set value 5")).toMatchObject({success: true});
    expect(root).toMatchObject(nbt.compound({Items: nbt.list("compound", [nbt.compound({id: nbt.string("minecraft:stone"), count: nbt.int(5)})])}));
    expect(run("data remove block 0 0 0 Items[0].count")).toMatchObject({success: true});
    expect(root.value.get("Items")).toMatchObject({value: []});
  });

  it("reads the item of a decorated pot but does not write it (#1033)", () => {
    const name = 'item.components{"minecraft:item_name":"Key"}';
    for (const line of [
      "data get block 0 0 0 item", "data get block 0 0 0 item.count 2", 'data get block 0 0 0 item.components."minecraft:item_name"', "data get block 0 0 0 {item:{count:1}}.item.id",
      "data modify storage a:b c set from block 0 0 0 item", "data modify block 1 0 0 Items append from block 0 0 0 item",
      `execute if data block 0 0 0 ${name} run say x`, 'execute unless data block 0 0 0 item{id:"minecraft:apple"} run say x', "function a:b with block 0 0 0 item",
      'execute if block 0 0 0 decorated_pot{item:{id:"minecraft:apple"}} run say x',
    ]) expect(rejection(line), line).toBeUndefined();
    for (const [line, reason] of [
      ['data modify block 0 0 0 item set value {id:"minecraft:apple"}', "block key item cannot be written"],
      ["data modify block 0 0 0 {}.item.count set value 2", "block key item cannot be written"],
      ["data remove block 0 0 0 item", "block key item cannot be written"],
      ['data merge block 0 0 0 {item:{id:"minecraft:apple"}}', "block key item cannot be written"],
      ["execute store result block 0 0 0 item.count int 1 run say x", "block key item cannot be written"],
      ["data get block 0 0 0 item.tag", "item key tag is not exposed"],
      ['data get block 0 0 0 item.components."minecraft:lore"', "item component minecraft:lore cannot be read from a Bedrock container"],
      ['execute if data block 0 0 0 item{components:{"minecraft:lore":[]}} run say x', "item component minecraft:lore cannot be read from a Bedrock container"],
      ['execute if data block 0 0 0 {item:{id:"minecraft:not_an_item"}} run say x', "no unambiguous Bedrock item mapping for minecraft:not_an_item"],
      ['execute if block 0 0 0 decorated_pot{item:{id:"minecraft:not_an_item"}} run say x', "no unambiguous Bedrock item mapping for minecraft:not_an_item"],
    ] as const) expect(rejection(line), line).toBe("unsupported block NBT: " + reason);

    const root = nbt.compound({item: nbt.compound({id: nbt.string("minecraft:iron_ingot"), count: nbt.int(1), components: nbt.compound({"minecraft:item_name": nbt.string("Key")})})});
    const stone = {kind: "block" as const, id: "minecraft:decorated_pot", states: {}, tag: false};
    const run = (line: string, read: NonNullable<ExecutionHost["readBlockNbt"]>) => executeCommand(new RuntimeState({entities: () => [], readBlock: () => stone, readBlockNbt: read}), parse(line));
    const conditions = [`if data block 0 0 0 ${name}`, "if block 0 0 0 decorated_pot{item:{count:1}}"];
    for (const condition of conditions) {
      expect(run(`execute ${condition}`, () => root), condition).toMatchObject({success: true});
      expect(run(`execute ${condition}`, () => nbt.compound({})), condition).toMatchObject({success: false});
      // Neither the condition nor its opposite holds for a pot that could not be read.
      const unread = () => ({success: false as const, error: "unread pot"});
      for (const line of [condition, condition.replace("if", "unless")]) expect(run(`execute ${line}`, unread), line).toMatchObject({success: false, error: "unread pot"});
    }
    expect(run("data modify storage a:b c set from block 0 0 0 item", () => ({success: false, error: "unread pot"}))).toMatchObject({success: false, error: "unread pot"});
  });

  it("compares what a moving piston carries by the block's name (#1420)", () => {
    const prepared = (line: string, version = "26.3") => {
      const ir = parse(line);
      prepareMovingBlocks(ir, mappings, version);
      return {ir, error: runtimeLineRejection(ir, functionHostProfile, {mappings})?.error ?? blockItemValueRejection(ir, mappings)};
    };
    const at = (nbt: string) => `execute if block 0 0 0 moving_piston{${nbt}} run say x`, data = (nbt: string) => `execute unless data block 0 0 0 {${nbt}} run say x`;
    for (const form of [at, data]) {
      const accepted: [string, string][] = [
        ['blockState:{Name:"minecraft:iron_block"},progress:0.0f,extending:1b,facing:4', "1.20.4"], ['blockState:{Name:"oak_log"}', "26.2"],
        ['blockState:"minecraft:iron_block",progress:0.0f', "26.3"], ['blockState:{id:"minecraft:oak_log"}', "26.3"],
        ['extending:1b,progress:0.0f,facing:4,source:0b', "1.20.4"], ['block_state:{Name:"minecraft:red_carpet"}', "1.20.4"],
      ];
      for (const [pattern, version] of accepted) expect(prepared(form(pattern), version).error, pattern).toBeUndefined();
      const rejected: [string, string][] = [
        // States are not compared, and 26.3 writes only blocks with properties as a compound.
        ['blockState:{Name:"minecraft:oak_log",Properties:{axis:"x"}}', "1.20.4"], ['blockState:{id:"minecraft:iron_block"}', "26.3"],
        ['blockState:"minecraft:oak_log"', "26.3"], ['blockState:{Name:"minecraft:iron_block"}', "26.3"], ['blockState:{Name:"other:block"}', "1.20.4"],
      ];
      for (const [pattern, version] of rejected) expect(prepared(form(pattern), version).error, pattern).toContain("blockState is compared only by the name");
    }
    for (const line of ["data modify block 0 0 0 progress set value 1f", "execute store result block 0 0 0 facing int 1 run say x"]) expect(rejection(line), line).toContain("cannot be written");
    expect(movingBlockStates("minecraft:oak_log", mappings)).toHaveLength(3);
    // The host places blocks to compare them, which a command block's callback cannot.
    expect([at('blockState:"minecraft:iron_block"'), at("extending:1b")].map(line => blockNbtNeedsWritablePhase(prepared(line).ir))).toEqual([true, false]);

    let id = "minecraft:iron_block";
    const run = (line: string, version: string) => executeCommand(new RuntimeState({
      entities: () => [], readBlock: () => ({kind: "block", id: "minecraft:moving_piston", states: {}, tag: false}),
      readBlockNbt: () => nbt.compound({[movingBlockKey]: nbt.string(id), progress: nbt.float(0), extending: nbt.byte(1), facing: nbt.byte(4), source: nbt.byte(0)}),
    }), prepared(line, version).ir).success;
    const iron = 'execute if block 0 0 0 moving_piston{blockState:{Name:"minecraft:iron_block"},progress:0.0f,extending:1b,facing:4}';
    expect(run(iron, "1.20.4")).toBe(true);
    expect(run(iron.replace("facing:4", "facing:5"), "1.20.4")).toBe(false);
    expect(run('execute unless data block 0 0 0 {block_state:{Name:"minecraft:iron_block"}} if data block 0 0 0 {extending:1b,progress:0.0f}', "1.20.4")).toBe(true);
    // `facing` became a byte in 1.21.5, and a pattern matches only its own type.
    const facing = (type: string) => `execute if block 0 0 0 moving_piston{facing:4${type}}`;
    expect(["1.21.4", "1.21.5", "26.3"].map(version => [run(facing(""), version), run(facing("b"), version)])).toEqual([[true, false], [false, true], [false, true]]);
    id = "minecraft:gold_block";
    expect(run(iron, "1.20.4")).toBe(false);
  });

  it("names the path, item or component it cannot hold", () => {
    for (const [line, reason] of [
      ["data get block 0 0 0", "reading the whole block NBT is not supported"],
      ["data get block 0 0 0 front_text.messages", "block key front_text is not exposed"],
      ["data merge block 0 0 0 {Items:[],LootTable:\"a:b\"}", "block key LootTable cannot be written"],
      ["data remove block 0 0 0 Lock", "block key Lock cannot be written"],
      ["data get block 0 0 0 Items[0].tag", "item key tag is not exposed"],
      ["data get block 0 0 0 Items[0].components.\"minecraft:lore\"", "item component minecraft:lore cannot be read from a Bedrock container"],
      ["execute if data block 0 0 0 Items[{components:{\"minecraft:custom_name\":\"x\"}}] run say x", "item component minecraft:custom_name cannot be read from a Bedrock container"],
      ["function a:b with block 0 0 0 front_text", "block key front_text is not exposed"],
      ["execute if block 0 0 0 chest{Lock:\"a\"} run say x", "block key Lock is not exposed"],
      ["execute unless block 0 0 0 chest{Items:[{components:{\"minecraft:lore\":[]}}]} run say x", "item component minecraft:lore cannot be read from a Bedrock container"],
      ["execute if block 0 0 0 chest{Items:[{id:\"minecraft:not_an_item\"}]} run say x", "no unambiguous Bedrock item mapping for minecraft:not_an_item"],
      ["execute store result block 0 0 0 BurnTime int 1 run say x", "block key BurnTime cannot be written"],
      ["data modify block 0 0 0 Items append value {Slot:0b,id:\"minecraft:not_an_item\"}", "no unambiguous Bedrock item mapping for minecraft:not_an_item"],
      ["execute if data block 0 0 0 Items[{id:\"minecraft:not_an_item\"}] run say x", "no unambiguous Bedrock item mapping for minecraft:not_an_item"],
    ] as const) expect(rejection(line), line).toBe("unsupported block NBT: " + reason);
  });

  it("accepts locks whose condition it can compare and names the others", () => {
    for (const line of [
      'data modify block 0 0 0 lock set value {items:"minecraft:barrier"}', "data modify block 0 0 0 lock set from storage a:b lock", "data modify block 0 0 0 lock.items set value stone",
      'data merge block 0 0 0 {lock:{components:{custom_name:"x"}}}', 'data merge block 0 0 0 {lock:""}', "data remove block 0 0 0 lock", "data get block 0 0 0 lock",
    ]) {
      expect(rejection(line), line).toBeUndefined();
      expect(evaluatesInRuntime(parse(line)), line).toBe(true);
    }
    for (const line of [
      "execute unless data block 0 0 0 lock run say x", 'execute if data block 0 0 0 {lock:{items:"minecraft:barrier"}} run say x', "execute if block 0 0 0 barrel{lock:{count:2}} run say x",
    ]) expect(rejection(line), line).toBeUndefined();
    for (const [line, reason] of [
      ['data modify block 0 0 0 lock set value {items:"#minecraft:planks"}', "unsupported resource ID or tag"],
      ["data modify block 0 0 0 lock merge value {components:{unbreakable:{}}}", "unsupported component minecraft:unbreakable"],
      ["data merge block 0 0 0 {lock:{items:not_an_item}}", "inexact item mapping minecraft:not_an_item"],
      ["data modify block 0 0 0 {}.lock.components set value {lore:[]}", "unsupported component minecraft:lore"],
    ] as const) expect(rejection(line), line).toBe("unsupported block NBT: lock condition: " + reason);
  });

  it("accepts a LootTable only when a command assigns a table", () => {
    for (const line of ['data modify block 0 0 0 LootTable set value "a:b"', "execute positioned 1 2 3 run data modify block ~ ~ ~ LootTable set value \"b/c\""]) {
      expect(rejection(line), line).toBeUndefined();
      expect(evaluatesInRuntime(parse(line)), line).toBe(true);
    }
    expect(lootCommandTable(parse("data modify block 0 0 0 LootTable set value \"b/c\""))).toBe("minecraft:b/c");
    expect(lootCommandRejection(parse('data modify block 0 0 0 LootTable set value "a:b"'), new Set())).toBe("ルートテーブル a:b がデータパックにない");
    for (const line of [
      'data modify block 0 0 0 LootTable set value ""', "data modify block 0 0 0 LootTable set value 5", "data modify block 0 0 0 LootTable set from storage a:b c",
      'data modify block 0 0 0 LootTable append value "a:b"', "data remove block 0 0 0 LootTable", 'data modify block 0 0 0 LootTableSeed set value 5L',
    ]) expect(rejection(line), line).toMatch(/block key LootTable(?:Seed)? cannot be written/);
    for (const line of ["data get block 0 0 0 LootTable", "execute if data block 0 0 0 LootTable run say x", "data modify storage a:b c set from block 0 0 0 LootTable"]) {
      expect(rejection(line), line).toBe("unsupported block NBT: block key LootTable is not exposed");
    }
  });

  it("prepares containers placed with items and reports what it leaves out", () => {
    const prepare = (line: string) => {
      const ir = parse(line);
      return {result: prepareBlockPlacement(ir, ctx), runtime: evaluatesInRuntime(ir)};
    };
    expect(prepare("setblock 0 0 0 chest{Items:[{Slot:0b,id:\"minecraft:apple\",count:1}],Lock:{}} keep")).toMatchObject({
      runtime: true, result: {kind: "container", placement: {id: "minecraft:chest", mode: "keep"}, warnings: ["容器 NBT の Lock を省略した"]},
    });
    expect(prepare("setblock 0 0 0 chest{lock:{items:stone}}")).toMatchObject({runtime: true, result: {kind: "container", warnings: []}});
    expect(prepare("setblock 0 0 0 chest{lock:{components:{unbreakable:{}}}}")).toMatchObject({runtime: true, result: {warnings: ["容器 NBT の lock を省略した"]}});
    expect(prepare("setblock 0 0 0 chest{LootTable:\"a:b\"}")).toMatchObject({runtime: false, result: {reason: expect.stringContaining("LootTable")}});
    expect(prepare("setblock 0 0 0 chest{Items:[{id:\"minecraft:not_an_item\"}]}")).toMatchObject({runtime: false, result: {reason: expect.stringContaining("not_an_item")}});
    // Plain containers, other blocks and strict placement stay with the native rewrite.
    for (const line of ["setblock 0 0 0 chest", "setblock 0 0 0 jukebox{RecordItem:{}}", "setblock 0 0 0 chest{Items:[]} strict"]) expect(prepare(line).result, line).toBeUndefined();
  });

  it("reads 1.20.4 stacks in their current form", () => {
    const convert = (line: string) => {
      const normalized = normalizeCommandIR(parse(line), "1.20.4");
      if (!normalized.ok) throw Error(normalized.reason);
      return normalized.ir.command!.nodes;
    };
    expect(convert("data get block 0 0 0 Items[{id:\"minecraft:apple\",Count:2b}].Count").at(-1)!.value)
      .toEqual({kind: "nbtPath", path: [
        {kind: "key", key: "Items"}, {kind: "filter", filter: nbt.compound({id: nbt.string("minecraft:apple"), count: nbt.int(2)})}, {kind: "key", key: "count", legacyCount: true},
      ]});
    expect(convert("data merge block 0 0 0 {Items:[{Slot:0b,id:\"minecraft:bow\",Count:1b,tag:{key:1b}}]}").at(-1)!.value)
      .toEqual(parse("data merge block 0 0 0 {Items:[{Slot:0b,id:\"minecraft:bow\",count:1,components:{\"minecraft:custom_data\":{key:1b}}}]}").command!.nodes.at(-1)!.value);
    // A tag that needs its own component conversion is reported instead of dropped.
    const enchanted = normalizeCommandIR(parse("data merge block 0 0 0 {Items:[{Slot:0b,id:\"minecraft:bow\",Count:1b,tag:{Enchantments:[]}}]}"), "1.20.4");
    expect(enchanted.ok && blockItemValueRejection(enchanted.ir, mappings)).toBe("unsupported block NBT: the legacy item tag needs a conversion to item components");
  });

  it("fails for blocks without a container and leaves the container alone when an edit fails", () => {
    let root = nbt.compound({Items: nbt.list("compound", [])});
    let edits = 0;
    const host: ExecutionHost = {
      entities: () => [], readBlock: () => undefined, blockNbtStore: () => ({success: false, error: "not used"}),
      readBlockNbt: (_dimension, [x]) => x === 0 ? root : undefined,
      editBlockNbt: (_dimension, [x], edit) => {
        if (x !== 0) return {success: false, error: "no container"};
        const next = nbt.compound(Object.fromEntries(root.value)), result = edit(next);
        if (result.success) { root = next; edits++; }
        return result;
      },
    };
    const state = new RuntimeState(host);
    const run = (line: string) => executeCommand(state, parse(line));
    expect(run("data merge block 0 0 0 {Items:[{Slot:0b,id:\"minecraft:apple\",count:3}]}")).toMatchObject({success: true, result: 1});
    expect(run("data merge block 0 0 0 {Items:[{Slot:0b,id:\"minecraft:apple\",count:3}]}")).toMatchObject({success: false, error: "nothing changed"});
    expect(edits).toBe(1);
    expect(run("data get block 0 0 0 Items[0].count 2")).toMatchObject({success: true, result: 6});
    expect(run("execute if data block 0 0 0 Items[0]")).toMatchObject({success: true, result: 1});
    for (const line of ["data get block 1 0 0 Items", "execute unless data block 1 0 0 Items", "execute store result block 1 0 0 Items[0].count int 1 run data get block 0 0 0 Items"]) {
      expect(run(line), line).toMatchObject({success: false, error: "the target block is not loaded or exposes no container to the Script API"});
    }
  });
});
