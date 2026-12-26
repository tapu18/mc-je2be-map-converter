import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { alsoMatched, blockEntities, CommandParser, deserializeCommandIR, MappingLookup, nbt, nbtToPlain, readAdvancementDefinition, RuntimeState, serializeCommandIR, toCommandIR, writeNbt, type CommandBlockInfo, type CommandIR, type CommandTreeNode, type NbtTag } from "@je2be/core";
import { expect, it } from "vitest";
import { unconvertedOutcome } from "./chain-assessment.ts";
import { chainStopLimit, chainStopNote, compileRuntimeChain, deferredBedrock, deferredReads, deferredNbt, deferredRepeatOrder, deferredSuccess, delegatedResult, sharedStatePrefix } from "./command-chains.ts";
import { anyState } from "./chain-hazards.ts";
import { prepareWorldCommands } from "./command-rewrite.ts";
import { fixedJavaDataVersion, fixedJavaVersion } from "./java-grammars.ts";
import { JavaWorld } from "./java-world.ts";
import { LecternStructures } from "./lectern-structures.ts";

type FixtureBlock = {
  x: number; z: number; command: string; facing: CommandBlockInfo["facing"];
  chain?: boolean; repeat?: boolean; conditional?: boolean;
  /** Needs redstone (NBT auto 0). */
  redstone?: boolean;
  /** A non-command block instead of a command block. */
  block?: { name: string; properties: Record<string, string> };
  /** Block entity data of `block`. */
  entity?: Record<string, NbtTag>;
};

function writeRegion(dir: string, chunkZ: number, blocks: FixtureBlock[]) {
  const palette = [nbt.compound({ Name: nbt.string("minecraft:air") })];
  const states = new BigInt64Array(256);
  for (const [index, block] of blocks.entries()) {
    palette.push(block.block ? nbt.compound({
      Name: nbt.string(block.block.name),
      Properties: nbt.compound(Object.fromEntries(Object.entries(block.block.properties).map(([k, v]) => [k, nbt.string(v)]))),
    }) : nbt.compound({
      Name: nbt.string(block.chain ? "minecraft:chain_command_block" : block.repeat ? "minecraft:repeating_command_block" : "minecraft:command_block"),
      Properties: nbt.compound({ facing: nbt.string(block.facing!), conditional: nbt.string(String(!!block.conditional)) }),
    }));
    const i = (block.z % 16) * 16 + block.x;
    states[i >> 4] = states[i >> 4]! | (BigInt(index + 1) << BigInt((i % 16) * 4));
  }
  const body = writeNbt({ name: "", tag: nbt.compound({
    xPos: nbt.int(0), zPos: nbt.int(chunkZ),
    sections: nbt.list("compound", [nbt.compound({ Y: nbt.byte(0), block_states: nbt.compound({
      palette: nbt.list("compound", palette), data: { type: "longArray", value: states },
    }) })]),
    block_entities: nbt.list("compound", blocks.filter(block => !block.block || block.entity).map(block => nbt.compound(block.entity ? {
      ...block.entity, x: nbt.int(block.x), y: nbt.int(0), z: nbt.int(block.z),
    } : {
      id: nbt.string("minecraft:command_block"), x: nbt.int(block.x), y: nbt.int(0), z: nbt.int(block.z),
      Command: nbt.string(block.command), auto: nbt.byte(block.redstone ? 0 : 1), powered: nbt.byte(1), SuccessCount: nbt.int(2),
    }))),
    // In the order of `blocks`.
    block_ticks: nbt.list("compound", blocks.filter(block => block.repeat).map(block => nbt.compound({
      i: nbt.string("minecraft:repeating_command_block"), p: nbt.int(0), t: nbt.int(1), x: nbt.int(block.x), y: nbt.int(0), z: nbt.int(block.z),
    }))),
  }) }, "java");
  const sectors = Math.ceil((body.length + 5) / 4096);
  const region = Buffer.alloc((2 + sectors) * 4096);
  region.writeUInt32BE((2 << 8) | sectors, (chunkZ % 32) * 32 * 4);
  region.writeUInt32BE(body.length + 1, 8192);
  region[8196] = 3;
  region.set(body, 8197);
  writeFileSync(join(dir, `r.0.${Math.floor(chunkZ / 32)}.mca`), region);
}

it("reports native, runtime and unsupported chains at their Java coordinates", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-chains-"));
  try {
    const region = join(dir, "region");
    mkdirSync(region);
    writeFileSync(join(dir, "level.dat"), gzipSync(writeNbt({ name: "", tag: nbt.compound({
      Data: nbt.compound({ DataVersion: nbt.int(fixedJavaDataVersion) }),
    }) }, "java")));
    const tree: CommandTreeNode = { type: "root", children: {
      say: { type: "literal", children: { message: { type: "argument", parser: "minecraft:message", executable: true } } },
      return: { type: "literal", children: { value: { type: "argument", parser: "brigadier:integer", executable: true } } },
      tellraw: { type: "literal", children: { targets: { type: "argument", parser: "minecraft:entity", properties: { type: "entities", amount: "multiple" },
        children: { message: { type: "argument", parser: "minecraft:component", executable: true } } } } },
    } };
    const commandsJson = join(dir, "commands.json");
    const blocksJson = join(dir, "blocks.json");
    writeFileSync(commandsJson, JSON.stringify(tree));
    writeFileSync(blocksJson, "{}");
    writeRegion(region, 31, [
      { x: 0, z: 511, command: "return 1", facing: "south" },
      { x: 2, z: 511, command: "say guarded", facing: "south" },
      { x: 4, z: 511, command: "say native", facing: "south" },
      { x: 6, z: 511, command: "return 1", facing: "south" },
      // A chain whose every command is unsupported stays unsupported instead of skipping all of them (#747).
      { x: 8, z: 511, command: "", facing: "south" },
    ]);
    writeRegion(region, 32, [
      { x: 0, z: 512, command: "say delegated", facing: "south", chain: true, conditional: true },
      { x: 2, z: 512, command: "return 1", facing: "south", chain: true, conditional: true },
      { x: 6, z: 512, command: "say joined", facing: "south", chain: true },
      { x: 7, z: 512, command: "say second head", facing: "west" },
      { x: 10, z: 512, command: "say loop", facing: "east", chain: true },
      { x: 11, z: 512, command: "say loop", facing: "west", chain: true },
      { x: 8, z: 512, command: "tellraw @a {nbt:'p',storage:'a:b'}", facing: "south", chain: true },
    ]);
    const mappings = new MappingLookup({
      schemaVersion: 1, source: { repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {} }, blocks: [], items: [],
    });
    const {report, runtimeChains} = prepareWorldCommands(dir, { commandsJson, blocksJson, mappingsJson: "" }, mappings, {
      datapacks: { schemaVersion: 1, packs: [] }, nativeCommands: [],
    });
    const site = (x: number, z: number) => ({ dimension: "minecraft:overworld", pos: [x, 0, z] });
    expect(report.chains).toEqual([
      { head: site(0, 511), blocks: [[0, 0, 511], [0, 0, 512]], status: "runtime",
        reason: expect.stringContaining("BE コマンド 1 個"), at: site(0, 511), launcherId: "chain@0" },
      // #93 decision 2: the delegated `say` reports BE's successCount when the whole chain runs after the tick.
      { head: site(2, 511), blocks: [[2, 0, 511], [2, 0, 512]], status: "runtime", deferred: true, launcherId: "chain@1",
        reason: deferredSuccess, at: site(2, 512) },
      { head: site(4, 511), blocks: [[4, 0, 511]], status: "native", reason: expect.stringContaining("BE コマンド") },
      { head: site(6, 511), blocks: [[6, 0, 511], [6, 0, 512], [7, 0, 512]], status: "unsupported", reason: expect.stringContaining("合流") },
      // The runtime reads the value and delegates the resulting rawtext in the writable phase (#840).
      { head: site(8, 511), blocks: [[8, 0, 511], [8, 0, 512]], status: "runtime", deferred: true, launcherId: "chain@4", reason: deferredNbt, at: site(8, 512) },
      { head: site(10, 512), blocks: [[10, 0, 512], [11, 0, 512]], status: "unsupported", reason: expect.stringContaining("ループ") },
    ]);
    const chain = runtimeChains["chain@0"]!;
    expect(Object.keys(runtimeChains)).toEqual(["chain@0", "chain@1", "chain@4"]);
    expect(runtimeChains["chain@1"]).toMatchObject({deferred: true, nativeCommands: [["say guarded", "say guarded"]]});
    expect(chain.nativeCommands).toEqual([["say delegated", "say delegated"]]);
    expect(deserializeCommandIR(chain.blocks[0]!.command!)).toMatchObject({ok: true, document: {ir: {source: "return 1"}}});
    const world = new JavaWorld(dir);
    const read = (chunkZ: number) => blockEntities(world.chunk("minecraft:overworld", 0, chunkZ)!).map(nbtToPlain);
    expect(read(31)).toEqual(expect.arrayContaining([
      expect.objectContaining({x: 0, Command: 'je2be:run "chain@0" ~ ~ ~ ^ ^ ^1 minecraft:overworld', auto: 1}),
      expect.objectContaining({x: 2, Command: 'je2be:run "chain@1" ~ ~ ~ ^ ^ ^1 minecraft:overworld', auto: 1}),
    ]));
    expect(read(32)).toEqual(expect.arrayContaining([
      expect.objectContaining({x: 0, Command: "", auto: 0, powered: 0, SuccessCount: 0}),
      expect.objectContaining({x: 2, Command: "", auto: 0}),
    ]));
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

it("ranks deferred chains of one button in Java's neighbor update order and reports what BE cannot keep (#722)", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-chains-"));
  try {
    const region = join(dir, "region");
    mkdirSync(region);
    writeFileSync(join(dir, "level.dat"), gzipSync(writeNbt({ name: "", tag: nbt.compound({
      Data: nbt.compound({ DataVersion: nbt.int(fixedJavaDataVersion) }),
    }) }, "java")));
    const tree: CommandTreeNode = { type: "root", children: {
      say: { type: "literal", children: { message: { type: "argument", parser: "minecraft:message", executable: true } } },
      return: { type: "literal", children: { value: { type: "argument", parser: "brigadier:integer", executable: true } } },
    } };
    const commandsJson = join(dir, "commands.json");
    const blocksJson = join(dir, "blocks.json");
    writeFileSync(commandsJson, JSON.stringify(tree));
    writeFileSync(blocksJson, "{}");
    // A wall button at (5,0,5) attached to the north head. Java runs west, east, then north (the attached block).
    // West and north consume a delegated success and are deferred; east stays native and runs before them in BE.
    writeRegion(region, 0, [
      { x: 5, z: 5, command: "", facing: undefined, block: { name: "minecraft:stone_button", properties: { face: "wall", facing: "south", powered: "false" } } },
      { x: 5, z: 4, command: "say north", facing: "north", redstone: true },
      { x: 5, z: 3, command: "return 1", facing: "north", chain: true, conditional: true },
      { x: 4, z: 5, command: "say west", facing: "west", redstone: true },
      { x: 3, z: 5, command: "return 1", facing: "west", chain: true, conditional: true },
      { x: 6, z: 5, command: "say east", facing: "east", redstone: true },
      // Not next to the button: no rank.
      { x: 9, z: 9, command: "say far", facing: "east", redstone: true },
      { x: 10, z: 9, command: "return 1", facing: "east", chain: true, conditional: true },
    ]);
    const mappings = new MappingLookup({
      schemaVersion: 1, source: { repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {} }, blocks: [], items: [],
    });
    const {report, runtimeChains} = prepareWorldCommands(dir, { commandsJson, blocksJson, mappingsJson: "" }, mappings, {
      datapacks: { schemaVersion: 1, packs: [] }, nativeCommands: [],
    });
    const launcher = (x: number, z: number) => report.chains.find(c => c.head.pos[0] === x && c.head.pos[2] === z)!;
    expect(launcher(6, 5)).toMatchObject({ status: "native" });
    const input = "minecraft:overworld 5,0,5";
    expect(runtimeChains[launcher(4, 5).launcherId!]).toMatchObject({ deferred: true, order: { input, rank: 0 } });
    expect(runtimeChains[launcher(5, 4).launcherId!]).toMatchObject({ deferred: true, order: { input, rank: 2 } });
    expect(runtimeChains[launcher(9, 9).launcherId!]).toMatchObject({ deferred: true });
    expect(runtimeChains[launcher(9, 9).launcherId!]!.order).toBeUndefined();
    const hazards = report.hazards.filter(h => h.kind === "input_order");
    expect(hazards).toEqual([expect.objectContaining({
      at: { dimension: "minecraft:overworld", pos: [5, 0, 5] },
      related: [[4, 0, 5], [6, 0, 5], [5, 0, 4]].map(pos => expect.objectContaining({ pos })),
    })]);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

it("ranks deferred always-active repeaters of one chunk in the order of the saved block ticks (#1135)", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-chains-"));
  try {
    const region = join(dir, "region");
    mkdirSync(region);
    writeFileSync(join(dir, "level.dat"), gzipSync(writeNbt({ name: "", tag: nbt.compound({
      Data: nbt.compound({ DataVersion: nbt.int(fixedJavaDataVersion) }),
    }) }, "java")));
    const tree: CommandTreeNode = { type: "root", children: {
      say: { type: "literal", children: { message: { type: "argument", parser: "minecraft:message", executable: true } } },
      return: { type: "literal", children: { value: { type: "argument", parser: "brigadier:integer", executable: true } } },
    } };
    const commandsJson = join(dir, "commands.json");
    const blocksJson = join(dir, "blocks.json");
    writeFileSync(commandsJson, JSON.stringify(tree));
    writeFileSync(blocksJson, "{}");
    // The conditional block consumes a delegated success, so its chain is deferred.
    const deferred = (x: number, z: number, redstone = false): FixtureBlock[] => [
      { x, z, command: `say ${x}`, facing: "east", repeat: true, redstone },
      { x: x + 1, z, command: "return 1", facing: "east", chain: true, conditional: true },
    ];
    writeRegion(region, 0, [
      ...deferred(8, 3), ...deferred(2, 3), ...deferred(5, 3),
      // A redstone repeater joins the order when it starts, and a BE native one runs before the queue.
      ...deferred(2, 9, true), { x: 8, z: 9, command: "say native", facing: "east", repeat: true },
    ]);
    const mappings = new MappingLookup({
      schemaVersion: 1, source: { repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {} }, blocks: [], items: [],
    });
    const {report, runtimeChains} = prepareWorldCommands(dir, { commandsJson, blocksJson, mappingsJson: "" }, mappings, {
      datapacks: { schemaVersion: 1, packs: [] }, nativeCommands: [],
    });
    const chain = (x: number, z: number) => report.chains.find(c => c.head.pos[0] === x && c.head.pos[2] === z)!;
    const input = "minecraft:overworld repeat 0,0";
    for (const [rank, x] of [8, 2, 5].entries()) {
      expect(runtimeChains[chain(x, 3).launcherId!]).toMatchObject({ deferred: true, order: { input, rank } });
    }
    expect(runtimeChains[chain(2, 9).launcherId!]).toMatchObject({ deferred: true });
    expect(runtimeChains[chain(2, 9).launcherId!]!.order).toBeUndefined();
    expect(chain(8, 9)).toMatchObject({ status: "native" });
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

const entities = (amount: string) => ({ type: "argument" as const, parser: "minecraft:entity", properties: { type: "entities", amount } });
it("runs native equipment probes and Item removal in the writable phase", () => {
  const path: CommandTreeNode = {type: "argument", parser: "minecraft:nbt_path", executable: true};
  const selector: CommandTreeNode = {...entities("single"), children: {path}};
  const entity: CommandTreeNode = {type: "literal", children: {target: selector}};
  const operation: CommandTreeNode = {type: "literal", children: {entity}};
  const parser = new CommandParser({type: "root", children: {
    data: {type: "literal", children: {get: operation, remove: operation}},
    execute: {type: "literal", children: {if: {type: "literal", children: {data: operation}}}},
  }}, {textFormat: "snbt"});
  const mappings = new MappingLookup({
    schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks: [], items: [],
  });
  const compile = (command: string) => compileRuntimeChain([{
    command, dimension: "minecraft:overworld", pos: [0, 0, 0], kind: "impulse", facing: "south",
    auto: true, conditional: false, trackOutput: false,
  }], {parser, mappings, blockDefaults: () => undefined}, fixedJavaVersion, "snbt", new RuntimeState(), new Map());
  expect(compile("data get entity @s equipment.mainhand{id:'minecraft:feather'}.count")).toMatchObject({deferred: "nbt"});
  expect(compile("execute if data entity @s equipment.mainhand{id:'minecraft:feather'}.id")).toMatchObject({deferred: "nbt"});
  expect(compile("data remove entity @s Item")).toMatchObject({deferred: "nbt"});
  expect(compile("data get entity @s Item.count")).toMatchObject({deferred: false});
});

it("fails mob equipment reads the runtime cannot make and marks open targets in chains (#1180)", () => {
  const path: CommandTreeNode = {type: "argument", parser: "minecraft:nbt_path", executable: true, redirect: ["execute"]};
  const parser = new CommandParser({type: "root", children: {
    say: {type: "literal", executable: true},
    execute: {type: "literal", children: {
      as: {type: "literal", children: {targets: {...entities("multiple"), redirect: ["execute"]}}},
      if: {type: "literal", children: {data: {type: "literal", children: {entity: {type: "literal", children: {target: {...entities("single"), children: {path}}}}}}}},
      run: {type: "literal"},
    }},
  }}, {textFormat: "snbt"});
  const mappings = new MappingLookup({
    schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks: [], items: [],
  });
  const compile = (...commands: string[]) => compileRuntimeChain(commands.map((command, index) => ({
    command, dimension: "minecraft:overworld", pos: [0, 0, index] as [number, number, number], kind: index ? "chain" as const : "impulse" as const, facing: "south" as const,
    auto: true, conditional: false, trackOutput: false,
  })) as Parameters<typeof compileRuntimeChain>[0], {parser, mappings, blockDefaults: () => undefined}, fixedJavaVersion, "snbt", new RuntimeState(), new Map());
  const components = `equipment.mainhand.components."minecraft:custom_data"{id:"memo"}`;
  // The block itself has no executor, so @s selects nothing as in Java.
  expect(compile(`execute if data entity @s ${components} run say`)).toMatchObject({unresolved: [], skipped: []});
  expect(compile(`execute as @a if data entity @s ${components} run say`)).toMatchObject({unresolved: [], skipped: []});
  expect(compile("say", `execute as @e[tag=golem] if data entity @s ${components} run say`)).toMatchObject({skipped: [], unresolved: [{
    at: {dimension: "minecraft:overworld", pos: [0, 0, 1]},
    reason: "equipment: the runtime reads this path only when the target is a player; the line fails for other entities",
  }]});
  expect(compile("say", `execute as @e[type=copper_golem] if data entity @s ${components} run say`)).toMatchObject({unresolved: [], skipped: [{
    at: {dimension: "minecraft:overworld", pos: [0, 0, 1]},
    reason: expect.stringMatching(/^unsupported entity NBT: equipment of minecraft:copper_golem is read with hasitem/),
  }]});
});

const readTree: CommandTreeNode = { type: "root", children: {
  function: { type: "literal", children: { name: { type: "argument", parser: "minecraft:function", executable: true } } },
  kill: { type: "literal", children: { targets: { ...entities("multiple"), executable: true } } },
  say: { type: "literal", children: { message: { type: "argument", parser: "minecraft:message", executable: true } } },
  setblock: { type: "literal", children: { pos: { type: "argument", parser: "minecraft:block_pos", children: {
    block: { type: "argument", parser: "minecraft:block_state", executable: true, children: { destroy: { type: "literal", executable: true } } } } } } },
  summon: { type: "literal", children: { entity: { type: "argument", parser: "minecraft:resource_location", executable: true,
    children: { pos: { type: "argument", parser: "minecraft:vec3", executable: true } } } } },
  scoreboard: { type: "literal", children: { players: { type: "literal", children: { set: { type: "literal", children: {
    targets: { type: "argument", parser: "minecraft:score_holder", properties: { amount: "multiple" }, children: {
      objective: { type: "argument", parser: "minecraft:objective", children: {
        score: { type: "argument", parser: "brigadier:integer", executable: true } } } } } } } } } } },
  execute: { type: "literal", children: {
    as: { type: "literal", children: { targets: { ...entities("multiple"), redirect: ["execute"] } } },
    on: { type: "literal", children: {
      passengers: { type: "literal", redirect: ["execute"] },
      vehicle: { type: "literal", redirect: ["execute"] },
    } },
    if: { type: "literal", children: { entity: { type: "literal", children: { entities: { ...entities("multiple"), executable: true, redirect: ["execute"] } } } } },
    run: { type: "literal" },
  } },
} };

it("defers chains whose runtime reads entities after a delegation to the writable phase (#364, #370)", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-chains-"));
  try {
    const region = join(dir, "region");
    mkdirSync(region);
    writeFileSync(join(dir, "level.dat"), gzipSync(writeNbt({ name: "", tag: nbt.compound({
      Data: nbt.compound({ DataVersion: nbt.int(fixedJavaDataVersion) }),
    }) }, "java")));
    const commandsJson = join(dir, "commands.json");
    const blocksJson = join(dir, "blocks.json");
    writeFileSync(commandsJson, JSON.stringify(readTree));
    writeFileSync(blocksJson, "{}");
    const kill = "kill @e[type=armor_stand,tag=g]";
    const summon = "summon minecraft:armor_stand 1270.5 -1.0 78.5";
    const score = "scoreboard players set @e[type=armor_stand,tag=g] flag 0";
    const lines: Record<string, string[]> = {
      // map_13:system/area08/gimmick_1/2/reset と同じ形
      "t:reset": [kill, summon, score],
      "t:read_first": [score, kill, summon],
      "t:delegate_only": [kill, summon],
      "t:fake_holder": [summon, "scoreboard players set #x flag 0"],
      "t:nested": ["function t:delegate_only", score],
      // 委譲しても、エンティティを変えない命令の後は読んでよい
      "t:inert": ["say hi", "setblock 0 0 0 minecraft:stone", score],
      // destroy はアイテムのエンティティを落とす
      "t:destroy": ["setblock 0 0 0 minecraft:stone destroy", score],
      "t:each": ["execute if entity @e[tag=h] run scoreboard players set #x flag 1", "kill @e[tag=h]"],
      "t:relation": [summon, "execute on vehicle run scoreboard players set #x flag 1"],
    };
    const parser = new CommandParser(readTree, { textFormat: "snbt" });
    const functions = Object.fromEntries(Object.entries(lines).map(([id, sources]) => [id, sources.map(source => {
      const parsed = parser.parse(source);
      if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
      return serializeCommandIR({ grammarVersion: fixedJavaVersion, textFormat: "snbt", ir: toCommandIR(source, parsed.nodes) });
    })]));
    const heads = [
      "function t:reset", "function t:read_first", "function t:delegate_only", "function t:fake_holder", "function t:nested",
      // 2体目の if entity は、1体目の kill の後に読む
      "function t:inert", "function t:destroy",
      "execute as @e[tag=g] run function t:each",
      // 委譲する命令の前に1回だけ選ぶ as は、委譲の後に読まない
      "execute as @e[tag=g] run function t:delegate_only",
      "function t:relation",
      "execute on passengers run function t:each",
    ];
    writeRegion(region, 0, heads.map((command, i) => ({ x: i * 2, z: 0, command, facing: "south" })));
    const mappings = new MappingLookup({
      schemaVersion: 1, source: { repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {} }, blocks: [], items: [],
    });
    const {report, runtimeChains} = prepareWorldCommands(dir, { commandsJson, blocksJson, mappingsJson: "" }, mappings, {
      datapacks: { schemaVersion: 1, packs: [{ functions, tags: {} }] },
      nativeCommands: [[kill, kill], [summon, summon], ["kill @e[tag=h]", "kill @e[tag=h]"], ["say hi", "say hi"],
        ["setblock 0 0 0 minecraft:stone", "setblock 0 0 0 stone"], ["setblock 0 0 0 minecraft:stone destroy", "setblock 0 0 0 stone destroy"]],
    });
    expect(report.chains.map(chain => [chain.head.pos[0], chain.status, chain.reason])).toEqual([
      [0, "runtime", deferredReads],
      [2, "runtime", expect.not.stringMatching(deferredReads)],
      [4, "runtime", expect.not.stringMatching(deferredReads)],
      [6, "runtime", expect.not.stringMatching(deferredReads)],
      [8, "runtime", deferredReads],
      [10, "runtime", expect.not.stringMatching(deferredReads)],
      [12, "runtime", deferredReads],
      [14, "runtime", deferredReads],
      [16, "runtime", expect.not.stringMatching(deferredReads)],
      [18, "runtime", deferredReads],
      [20, "runtime", deferredReads],
    ]);
    // Read-after-delegation seeds also pull chains sharing their scores into the writable phase.
    expect(report.chains.map(chain => runtimeChains[chain.launcherId!]!.deferred ?? false))
      .toEqual([true, true, false, true, true, true, true, true, false, true, true]);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

it.each(["block", "predicate", "entities"])("pulls shared-state chains into the deferred %s read phase (#625)", kind => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-625-"));
  try {
    const region = join(dir, "region");
    mkdirSync(region);
    writeFileSync(join(dir, "level.dat"), gzipSync(writeNbt({name: "", tag: nbt.compound({
      Data: nbt.compound({DataVersion: nbt.int(fixedJavaDataVersion)}),
    })}, "java")));
    const tree = structuredClone(readTree);
    Object.assign(tree.children!.execute!.children!.if!.children!, {
      block: {type: "literal", children: {pos: {type: "argument", parser: "minecraft:block_pos", children: {
        block: {type: "argument", parser: "minecraft:block_predicate", executable: true, redirect: ["execute"]},
      }}}},
      predicate: {type: "literal", children: {predicate: {type: "argument", parser: "minecraft:resource_location", executable: true, redirect: ["execute"]}}},
    });
    const commandsJson = join(dir, "commands.json");
    const blocksJson = join(dir, "blocks.json");
    writeFileSync(commandsJson, JSON.stringify(tree));
    writeFileSync(blocksJson, "{}");
    const parser = new CommandParser(tree, {textFormat: "snbt"});
    const lines = kind === "entities"
      ? ["kill @e[tag=v]", "scoreboard players set @e[tag=v] shared 1"]
      : [`execute if ${kind === "block" ? "block 0 1 0 minecraft:stone" : "predicate t:yes"} run scoreboard players set #v shared 1`];
    const serialize = (source: string) => {
      const parsed = parser.parse(source);
      if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
      return serializeCommandIR({grammarVersion: fixedJavaVersion, textFormat: "snbt", ir: toCommandIR(source, parsed.nodes)});
    };
    writeRegion(region, 0, [
      {x: 0, z: 0, facing: "south", command: "function t:seed"},
      // Native before propagation; shares state directly with the seed.
      {x: 2, z: 0, facing: "south", command: "scoreboard players set #v shared 2"},
      // Immediate runtime before propagation; shares state transitively via x=2.
      {x: 2, z: 1, facing: "south", chain: true, command: "scoreboard players set #t transit 1"},
      {x: 4, z: 0, facing: "south", command: "function t:immediate"},
      {x: 6, z: 0, facing: "south", command: "scoreboard players set #other unrelated 0"},
    ]);
    // A native command in a custom dimension cannot be pulled into the runtime.
    const customRegion = join(dir, "dimensions", "t", "custom", "region");
    mkdirSync(customRegion, {recursive: true});
    writeRegion(customRegion, 0, [{x: 0, z: 0, facing: "south", command: "scoreboard players set #v shared 3"}]);
    const mappings = new MappingLookup({schemaVersion: 1,
      source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}},
      blocks: [{java: {id: "minecraft:stone", states: {}}, bedrock: {id: "minecraft:stone", states: {}}}], items: []});
    const {report, runtimeChains} = prepareWorldCommands(dir, {commandsJson, blocksJson, mappingsJson: ""}, mappings, {
      datapacks: {schemaVersion: 1, packs: [{functions: {
        "t:seed": lines.map(serialize), "t:immediate": [serialize("scoreboard players set #t transit 2")],
      }, tags: {}, predicates: {"t:yes": {kind: "random", chance: 1}}}]},
      nativeCommands: [["kill @e[tag=v]", "kill @e[tag=v]"]],
    });
    const overworld = report.chains.filter(c => c.head.dimension === "minecraft:overworld");
    expect(overworld.map(c => [c.status, c.deferred ?? false, c.reason])).toEqual([
      ["runtime", true, deferredReads],
      ["runtime", true, expect.stringContaining(sharedStatePrefix)],
      ["runtime", true, expect.stringContaining(sharedStatePrefix)],
      ["native", false, expect.any(String)],
    ]);
    for (const c of overworld.filter(c => c.status === "runtime")) expect(runtimeChains[c.launcherId!]!.deferred).toBe(true);
    expect(report.chains.find(c => c.head.dimension === "t:custom")).toMatchObject({status: "native"});
    const hazards = report.hazards.filter(h => h.kind === "runtime_native_state");
    expect(hazards).toHaveLength(1);
    expect(hazards[0]).toMatchObject({state: "score shared"});
    expect([hazards[0]!.at, ...hazards[0]!.related!].map(s => s.dimension).sort())
      .toEqual(["minecraft:overworld", "minecraft:overworld", "t:custom"]);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

it("defers chains that consume a delegated success and pulls in chains sharing their state (#93 decision 2, #372)", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-chains-"));
  try {
    const region = join(dir, "region");
    mkdirSync(region);
    writeFileSync(join(dir, "level.dat"), gzipSync(writeNbt({ name: "", tag: nbt.compound({
      Data: nbt.compound({ DataVersion: nbt.int(fixedJavaDataVersion) }),
    }) }, "java")));
    const holder = { type: "argument" as const, parser: "minecraft:score_holder", properties: { amount: "multiple" } };
    const store = { type: "literal" as const, children: { score: { type: "literal" as const, children: { targets: { ...holder, children: {
      objective: { type: "argument" as const, parser: "minecraft:objective", redirect: ["execute"] } } } } } } };
    const tree: CommandTreeNode = { ...readTree, children: { ...readTree.children, execute: { type: "literal", children: {
      ...readTree.children!.execute!.children, store: { type: "literal", children: { result: store, success: store } },
    } } } };
    const commandsJson = join(dir, "commands.json");
    const blocksJson = join(dir, "blocks.json");
    writeFileSync(commandsJson, JSON.stringify(tree));
    writeFileSync(blocksJson, "{}");
    const parser = new CommandParser(tree, { textFormat: "snbt" });
    const functions = { "t:mark": ["say m"].map(source => {
      const parsed = parser.parse(source);
      if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
      return serializeCommandIR({ grammarVersion: fixedJavaVersion, textFormat: "snbt", ir: toCommandIR(source, parsed.nodes) });
    }) };
    const chain = (x: number, commands: string[]) => commands.map((command, z) => ({ x, z, command, facing: "south" as const, chain: z > 0, conditional: z > 0 && command.startsWith("scoreboard players set #killed") }));
    writeRegion(region, 0, [
      // The conditional block consumes the delegated kill's success.
      ...chain(0, ["function t:mark", "kill @e[tag=v]", "scoreboard players set #killed s 1"]),
      // BE commands only, but writes the seed's score holder: pulled in.
      ...chain(2, ["scoreboard players set #seen s 0", "scoreboard players set #a t 1"]),
      // Shares only `#a t` with the pulled chain: pulled in transitively.
      ...chain(4, ["scoreboard players set #a t 2"]),
      // Another holder of the same objective: unaffected.
      ...chain(6, ["scoreboard players set #b u 1"]),
      // Java's result value is not available from BE.
      ...chain(8, ["function t:mark", "execute store result score #n r run kill @e[tag=v]"]),
      ...chain(10, ["function t:mark", "execute store success score #ok r run kill @e[tag=v]"]),
    ].map(block => block.x === 2 && block.z === 0 ? { ...block, command: "scoreboard players set #killed s 0" } : block));
    const mappings = new MappingLookup({
      schemaVersion: 1, source: { repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {} }, blocks: [], items: [],
    });
    const {report, runtimeChains} = prepareWorldCommands(dir, { commandsJson, blocksJson, mappingsJson: "" }, mappings, {
      datapacks: { schemaVersion: 1, packs: [{ functions, tags: {} }] }, nativeCommands: [["say m", "say m"]],
    });
    const seed = "minecraft:overworld 0 0 0 のチェーンと";
    expect(report.chains.map(chain => [chain.head.pos[0], chain.status, chain.deferred ?? false, chain.reason])).toEqual([
      [0, "runtime", true, deferredSuccess],
      [2, "runtime", true, `${sharedStatePrefix}（${seed} score s）`],
      [4, "runtime", true, `${sharedStatePrefix}（${seed} score t）`],
      [6, "native", false, expect.any(String)],
      [8, "unsupported", false, delegatedResult],
      [10, "runtime", true, deferredSuccess],
    ]);
    expect(report.chains.filter(chain => chain.status === "runtime").map(chain => runtimeChains[chain.launcherId!]!.deferred))
      .toEqual([true, true, true, true]);
    // The runtime evaluates scores itself, so the pulled chain delegates nothing.
    expect(runtimeChains["chain@1"]!.nativeCommands).toEqual([]);
    const world = new JavaWorld(dir);
    const commands = blockEntities(world.chunk("minecraft:overworld", 0, 0)!).map(entity => nbtToPlain(entity) as Record<string, unknown>)
      .filter(entity => entity.z === 0).map(entity => [entity.x, entity.Command]);
    expect(commands).toEqual(expect.arrayContaining([
      [2, 'je2be:run "chain@1" ~ ~ ~ ^ ^ ^1 minecraft:overworld'],
      [4, 'je2be:run "chain@2" ~ ~ ~ ^ ^ ^1 minecraft:overworld'],
      [6, 'scoreboard players set "#b" u 1'],
    ]));
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

it("defers same-chunk repeaters that share state in Java's order, or leaves all of them and warns (#1241)", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-chains-"));
  try {
    const region = join(dir, "region");
    mkdirSync(region);
    writeFileSync(join(dir, "level.dat"), gzipSync(writeNbt({ name: "", tag: nbt.compound({
      Data: nbt.compound({ DataVersion: nbt.int(fixedJavaDataVersion) }),
    }) }, "java")));
    const commandsJson = join(dir, "commands.json");
    const blocksJson = join(dir, "blocks.json");
    writeFileSync(commandsJson, JSON.stringify(readTree));
    writeFileSync(blocksJson, "{}");
    const parser = new CommandParser(readTree, { textFormat: "snbt" });
    const parsed = parser.parse("say m");
    if (!parsed.ok) throw Error(parsed.error.message);
    const functions = { "t:mark": [serializeCommandIR({ grammarVersion: fixedJavaVersion, textFormat: "snbt", ir: toCommandIR("say m", parsed.nodes) })] };
    const set = (x: number, z: number, objective: string, extra: Partial<FixtureBlock> = {}): FixtureBlock =>
      ({ x, z, command: `scoreboard players set #v ${objective} ${x}`, facing: "south", repeat: true, ...extra });
    writeRegion(region, 0, [
      // Two BE native chains and one immediate runtime chain, placed in the order 8, 2, 5.
      set(8, 0, "s"), set(2, 0, "s"),
      { x: 5, z: 0, command: "function t:mark", facing: "south", repeat: true }, { ...set(5, 1, "s"), repeat: false, chain: true },
      // An impulse block that shares state moves along, and an unrelated repeater stays.
      set(11, 0, "s", { repeat: false }), set(13, 0, "alone"),
      // A comparator reads one of these two, so neither moves.
      set(1, 5, "t"), set(3, 5, "t"),
      { x: 1, z: 4, command: "", facing: undefined, block: { name: "minecraft:comparator", properties: { facing: "south" } }, entity: { id: nbt.string("minecraft:comparator") } },
      // A repeater that needs redstone has no saved order.
      set(1, 9, "u", { redstone: true }), set(3, 9, "u"),
    ]);
    const mappings = new MappingLookup({
      schemaVersion: 1, source: { repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {} }, blocks: [], items: [],
    });
    const {report, runtimeChains} = prepareWorldCommands(dir, { commandsJson, blocksJson, mappingsJson: "" }, mappings, {
      datapacks: { schemaVersion: 1, packs: [{ functions, tags: {} }] }, nativeCommands: [["say m", "say m"]],
    });
    const at = (x: number, z: number) => {
      const chain = report.chains.find(c => c.head.pos[0] === x && c.head.pos[2] === z)!;
      return { status: chain.status, deferred: chain.deferred ?? false, order: runtimeChains[chain.launcherId ?? ""]?.order };
    };
    const input = "minecraft:overworld repeat 0,0";
    expect([8, 2, 5].map(x => at(x, 0))).toEqual([0, 1, 2].map(rank => ({ status: "runtime", deferred: true, order: { input, rank } })));
    expect(report.chains.filter(c => c.reason === deferredRepeatOrder)).toHaveLength(1);
    expect(at(11, 0)).toEqual({ status: "runtime", deferred: true, order: undefined });
    for (const [x, z] of [[13, 0], [1, 5], [3, 5], [1, 9], [3, 9]] as const) expect(at(x, z), `${x} ${z}`).toMatchObject({ status: "native", deferred: false });
    expect(report.hazards.map(({ kind, state, at, related }) => [kind, state, [at, ...related!].map(site => site.pos)])).toEqual([
      ["repeat_block_state", "score t", [[1, 0, 5], [3, 0, 5]]],
      ["repeat_block_state", "score u", [[1, 0, 9], [3, 0, 9]]],
    ]);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

it("pulls in chains sharing a bossbar or entity Tags with a deferred chain (#1138)", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-chains-"));
  try {
    const region = join(dir, "region");
    mkdirSync(region);
    writeFileSync(join(dir, "level.dat"), gzipSync(writeNbt({ name: "", tag: nbt.compound({
      Data: nbt.compound({ DataVersion: nbt.int(fixedJavaDataVersion) }),
    }) }, "java")));
    const arg = (parser: string, extra: Partial<CommandTreeNode> = {}): CommandTreeNode => ({ type: "argument", parser, ...extra });
    const lit = (children: Record<string, CommandTreeNode> = {}, extra: Partial<CommandTreeNode> = {}): CommandTreeNode => ({ type: "literal", children, ...extra });
    const tree: CommandTreeNode = { ...readTree, children: { ...readTree.children,
      bossbar: lit({
        set: lit({ id: arg("minecraft:resource_location", { children: { value: lit({ value: arg("brigadier:integer", { executable: true }) }) } }) }),
        get: lit({ id: arg("minecraft:resource_location", { children: { value: lit({}, { executable: true }) } }) }),
      }),
      data: lit({
        modify: lit({ entity: lit({ target: { ...entities("single"), children: { targetPath: arg("minecraft:nbt_path", { children: {
          append: lit({ value: lit({ value: arg("minecraft:nbt_tag", { executable: true }) }) }) } }) } } }) }),
      }),
    } };
    const commandsJson = join(dir, "commands.json");
    const blocksJson = join(dir, "blocks.json");
    writeFileSync(commandsJson, JSON.stringify(tree));
    writeFileSync(blocksJson, "{}");
    const parser = new CommandParser(tree, { textFormat: "snbt" });
    const functions = { "t:mark": ["say m"].map(source => {
      const parsed = parser.parse(source);
      if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
      return serializeCommandIR({ grammarVersion: fixedJavaVersion, textFormat: "snbt", ir: toCommandIR(source, parsed.nodes) });
    }) };
    const seed = (x: number, command: string) => [
      { x, z: 0, command: "function t:mark", facing: "south" as const },
      { x, z: 1, command: "kill @e[tag=v]", facing: "south" as const, chain: true },
      // Consumes the delegated kill's success, so the chain runs after the tick.
      { x, z: 2, command, facing: "south" as const, chain: true, conditional: true },
    ];
    const single = (x: number, command: string) => ({ x, z: 0, command, facing: "south" as const });
    writeRegion(region, 0, [
      ...seed(0, "bossbar set demo:b value 1"),
      single(2, "bossbar get demo:b value"),
      ...seed(4, 'data modify entity @e[tag=w,limit=1] Tags append value "ready"'),
      single(6, "execute as @e[tag=ready] run say hi"),
      // Nothing shared: stays native.
      single(12, "bossbar get demo:other value"),
    ]);
    const mappings = new MappingLookup({
      schemaVersion: 1, source: { repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {} }, blocks: [], items: [],
    });
    const {report} = prepareWorldCommands(dir, { commandsJson, blocksJson, mappingsJson: "" }, mappings, {
      datapacks: { schemaVersion: 1, packs: [{ functions, tags: {} }] },
      nativeCommands: [["say m", "say m"], ["kill @e[tag=v]", "kill @e[tag=v]"], ["execute as @e[tag=ready] run say hi", "execute as @e[tag=ready] run say hi"],
        ["bossbar get demo:b value", "bossbar get demo:b value"], ["bossbar get demo:other value", "bossbar get demo:other value"]],
    });
    const head = (x: number) => `minecraft:overworld ${x} 0 0 のチェーンと`;
    expect(report.chains.map(chain => [chain.head.pos[0], chain.status, chain.deferred ?? false, chain.reason])).toEqual([
      [0, "runtime", true, deferredSuccess],
      [2, "runtime", true, `${sharedStatePrefix}（${head(0)} bossbar demo:b）`],
      [4, "runtime", true, deferredSuccess],
      [6, "runtime", true, `${sharedStatePrefix}（${head(4)} tag ready）`],
      [12, expect.any(String), false, expect.any(String)],
    ]);
    // The runtime reads and writes block NBT only in the writable phase, so a chain sharing managed block NBT is deferred
    // by itself; chain-hazards.test.ts covers its detection.
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

it("pulls in chains sharing any state with a chain that calls a Bedrock implementation, and warns for the rest (#1173)", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-1173-"));
  try {
    const region = join(dir, "region");
    mkdirSync(region);
    writeFileSync(join(dir, "level.dat"), gzipSync(writeNbt({name: "", tag: nbt.compound({
      Data: nbt.compound({DataVersion: nbt.int(fixedJavaDataVersion)}),
    })}, "java")));
    const commandsJson = join(dir, "commands.json");
    const blocksJson = join(dir, "blocks.json");
    writeFileSync(commandsJson, JSON.stringify(readTree));
    writeFileSync(blocksJson, "{}");
    writeRegion(region, 0, [
      // The staged copy of a function replaced by a Bedrock implementation is empty (tier3-rewrites.ts).
      {x: 0, z: 0, facing: "south", command: "function t:impl"},
      // Native before propagation; the implementation may read or write anything.
      {x: 2, z: 0, facing: "south", command: "scoreboard players set #v shared 2"},
      {x: 4, z: 0, facing: "south", command: "execute as @e[tag=ready] run say hi"},
      // Reads and writes nothing tracked: stays native.
      {x: 6, z: 0, facing: "south", command: "say plain"},
    ]);
    // A native command in a custom dimension cannot be pulled into the runtime.
    const customRegion = join(dir, "dimensions", "t", "custom", "region");
    mkdirSync(customRegion, {recursive: true});
    writeRegion(customRegion, 0, [{x: 0, z: 0, facing: "south", command: "scoreboard players set #v other 3"}]);
    const mappings = new MappingLookup({schemaVersion: 1,
      source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks: [], items: []});
    const {report, runtimeChains} = prepareWorldCommands(dir, {commandsJson, blocksJson, mappingsJson: ""}, mappings, {
      datapacks: {schemaVersion: 1, packs: [{functions: {"t:impl": []}, tags: {}}], bedrock: ["t:impl"]},
      nativeCommands: [["execute as @e[tag=ready] run say hi", "execute as @e[tag=ready] run say hi"], ["say plain", "say plain"]],
    });
    const seed = `${sharedStatePrefix}（minecraft:overworld 0 0 0 のチェーンと ${anyState}）`;
    expect(report.chains.map(c => [c.head.dimension, c.head.pos[0], c.status, c.deferred ?? false, c.reason])).toEqual([
      ["minecraft:overworld", 0, "runtime", true, deferredBedrock],
      ["minecraft:overworld", 2, "runtime", true, seed],
      ["minecraft:overworld", 4, "runtime", true, seed],
      ["minecraft:overworld", 6, "native", false, expect.any(String)],
      ["t:custom", 0, "native", false, expect.any(String)],
    ]);
    for (const c of report.chains.filter(c => c.status === "runtime")) expect(runtimeChains[c.launcherId!]!.deferred).toBe(true);
    const hazards = report.hazards.filter(h => h.kind === "runtime_native_state");
    expect(hazards).toMatchObject([{state: "score other", at: {dimension: "minecraft:overworld", pos: [0, 0, 0], function: "t:impl"}, related: [{dimension: "t:custom"}]}]);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

it("compiles block reads after delegated writes, including nested functions, without #364 rejection (#400)", () => {
  const tree = structuredClone(readTree);
  const condition: CommandTreeNode = {type: "literal", children: {
    block: {type: "literal", children: {pos: {type: "argument", parser: "minecraft:block_pos", children: {
      block: {type: "argument", parser: "minecraft:block_predicate", executable: true, redirect: ["execute"]},
    }}}},
    blocks: {type: "literal", children: {start: {type: "argument", parser: "minecraft:block_pos", children: {
      end: {type: "argument", parser: "minecraft:block_pos", children: {
        destination: {type: "argument", parser: "minecraft:block_pos", children: {
          all: {type: "literal", executable: true, redirect: ["execute"]},
          masked: {type: "literal", executable: true, redirect: ["execute"]},
        }},
      }},
    }}}},
  }};
  tree.children!.execute!.children!.if = condition;
  tree.children!.execute!.children!.unless = condition;
  tree.children!.gamerule = {type: "literal", children: {commandblockoutput: {type: "literal", executable: true}}};
  const parser = new CommandParser(tree, {textFormat: "snbt"});
  const tables: ConstructorParameters<typeof MappingLookup>[0] = {schemaVersion: 1,
    source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}},
    blocks: [{java: {id: "minecraft:stone", states: {}}, bedrock: {id: "minecraft:stone", states: {}}}], items: []};
  let mappings = new MappingLookup(tables);
  const parse = (source: string) => {
    const parsed = parser.parse(source);
    if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
    return toCommandIR(source, parsed.nodes);
  };
  const functions = new RuntimeState();
  const write = "setblock 1 2 3 minecraft:stone";
  const reads = [
    "execute if block 1 2 3 minecraft:stone run scoreboard players set #yes flag 1",
    "execute unless blocks 1 2 3 2 2 3 4 2 3 masked run scoreboard players set #no flag 1",
  ];
  functions.functions.set("t:write", [parse(write)]);
  functions.functions.set("t:read", reads.map(parse));
  functions.functions.set("t:entry", [parse("function t:write"), parse("function t:read")]);
  const compile = (source: string) => compileRuntimeChain([{
    dimension: "minecraft:overworld", pos: [0, 0, 0], kind: "impulse", facing: "south", conditional: false,
    auto: true, trackOutput: false, command: source,
  }], {parser, mappings, blockDefaults: () => ({})}, fixedJavaVersion, "snbt", functions, new Map([[write, write]]));
  const result = compile("function t:entry");
  expect(result).toMatchObject({deferred: "reads", chain: {deferred: true}});
  if (!("chain" in result)) throw Error(result.reason);
  expect(result.chain.nativeCommands).toContainEqual([
    "execute unless blocks 1 2 3 2 2 3 4 2 3 masked",
    "execute unless blocks 1 2 3 2 2 3 4 2 3 masked run gamerule commandblockoutput",
  ]);
  // A condition that cannot be represented on BE must reject the whole chain, never just the read.
  functions.functions.set("t:read", [parse("execute if block 1 2 3 minecraft:unmapped run scoreboard players set #yes flag 1")]);
  expect(compile("function t:entry")).toMatchObject({reason: "ブロック条件に対応する Java ブロックが対応表にない"});
  functions.functions.set("t:read", [parse("execute if blocks 1 2 3 2 2 3 4 2 3 all")]);
  expect(compile("function t:entry")).toMatchObject({deferred: "reads", chain: {deferred: true}});
  // The runtime checks a condition with a Bedrock predicate itself, still in the writable phase (#1411).
  const delegated = (source: string) => {
    const result = compile(source);
    if (!("chain" in result)) throw Error(result.reason);
    expect(result.deferred).toBe("reads");
    return result.chain.nativeCommands;
  };
  expect(delegated("execute if block 1 2 3 minecraft:stone run scoreboard players set #yes flag 1")).toEqual([]);
  // Without one, BE still evaluates it: here two Java blocks share the Bedrock block.
  mappings = new MappingLookup({...tables, blocks: [...tables.blocks, {java: {id: "minecraft:other", states: {}}, bedrock: {id: "minecraft:stone", states: {}}}]});
  expect(delegated("execute if block 1 2 3 minecraft:stone run scoreboard players set #yes flag 1")).toEqual([
    ["execute if block 1 2 3 minecraft:stone", `execute if block 1 2 3 minecraft:stone${alsoMatched("minecraft:stone").map(id => ` unless block 1 2 3 ${id}`).join("")} run gamerule commandblockoutput`]]);
});

it("routes supported selector NBT to runtime and reports unsupported keys at the command block", () => {
  const parser = new CommandParser({type: "root", children: {...readTree.children,
    tag: {type: "literal", children: {targets: {...entities("multiple"), children: {
      add: {type: "literal", children: {name: {type: "argument", parser: "brigadier:string", executable: true}}}, list: {type: "literal", executable: true},
    }}}},
  }}, {textFormat: "snbt"});
  const mappings = new MappingLookup({
    schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks: [], items: [],
  });
  const pos = [1, 0, 2] as const;
  const compile = (command: string) => compileRuntimeChain([{
    pos: [...pos], dimension: "minecraft:overworld", kind: "impulse", facing: "south", command,
    auto: false, conditional: false, trackOutput: false,
  }], {parser, mappings, blockDefaults: () => undefined}, fixedJavaVersion, "snbt", new RuntimeState(), new Map());
  expect(compile('execute if entity @e[type=item,nbt={Item:{id:"minecraft:apple",count:3}}]')).toMatchObject({
    chain: {blocks: [{command: expect.any(String)}]}, deferred: false,
  });
  // Commands the runtime delegates per selected entity run in the writable phase, without a planned delegate (#608).
  for (const command of ["kill @e[nbt={OnGround:1b}]", "tag @e[nbt={OnGround:1b}] add hit"]) {
    expect(compile(command), command).toMatchObject({chain: {nativeCommands: [], deferred: true}, deferred: "nbt", skipped: []});
  }
  expect(compile("tag @e[nbt={OnGround:1b}] list")).toMatchObject({reason: "ランタイム実行・BE への委譲ともに未対応: tag"});
  expect(compile("execute if entity @e[nbt={inGround:1b}]")).toEqual({
    at: {dimension: "minecraft:overworld", pos},
    reason: "unsupported entity NBT: nbt= cannot read inGround. Supported fields are Item, SelectedItem, player Inventory, equipment and XpLevel, dropped item PickupDelay, Age, OnGround, fall_distance, FallDistance, player SleepTimer, armor stand NoGravity, marker and interaction data, falling block BlockState and the id of active_effects",
  });
});

it("compiles advancement state changes and defers native commands reached through rewards", () => {
  const scope: CommandTreeNode = {type: "literal", children: {
    advancement: {type: "argument", parser: "minecraft:resource_key", executable: true},
  }};
  const operation: CommandTreeNode = {type: "literal", children: {
    targets: {...entities("multiple"), children: {only: scope}},
  }};
  const parser = new CommandParser({type: "root", children: {
    ...readTree.children,
    advancement: {type: "literal", children: {grant: operation, revoke: operation}},
  }}, {textFormat: "snbt"});
  const mappings = new MappingLookup({
    schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}},
    blocks: [], items: [],
  });
  const state = new RuntimeState();
  state.advancements.setDefinitions(new Map([
    ["test:flag", {criteria: ["flag"], requirements: [["flag"]], reward: "test:reward"}],
  ]));
  const native = "say reached";
  for (const [id, command] of [["test:reward", "function test:nested"], ["test:nested", native]] as const) {
    const parsed = parser.parse(command);
    if (!parsed.ok) throw Error(parsed.error.message);
    state.functions.set(id, [toCommandIR(command, parsed.nodes)]);
  }
  const compile = (command: string) => compileRuntimeChain([{
    command, dimension: "minecraft:overworld", pos: [0, 0, 0], kind: "impulse", facing: "south",
    conditional: false, auto: true, trackOutput: false,
  }], {parser, mappings, blockDefaults: () => undefined}, fixedJavaVersion, "snbt", state, new Map([[native, native]]));

  expect(compile("advancement grant @a only test:flag")).toMatchObject({
    deferred: "reward", chain: {deferred: true, nativeCommands: [[native, native]]},
  });
  expect(compile("advancement revoke @a only test:flag")).toMatchObject({
    deferred: false, chain: {nativeCommands: []},
  });
  expect(compile("execute if entity @a[advancements={test:flag=true}] run scoreboard players set #seen gate 1"))
    .toMatchObject({deferred: false, chain: {nativeCommands: []}});
});

it("defers a chain whose delegated command can achieve an advancement with a reward (#1239)", () => {
  const parser = new CommandParser({type: "root", children: {...readTree.children, clear: {type: "literal", executable: true}}}, {textFormat: "snbt"});
  const mappings = new MappingLookup({schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks: [], items: []});
  const compile = (trigger: string, reward?: string, command = "clear") => {
    const state = new RuntimeState();
    state.advancements.setDefinitions(new Map([["test:a", readAdvancementDefinition({criteria: {a: {trigger}}, ...(reward && {rewards: {function: reward}})})!]]));
    const parsed = parser.parse(command);
    if (!parsed.ok) throw Error(parsed.error.message);
    state.functions.set("test:items", [toCommandIR(command, parsed.nodes)]);
    return compileRuntimeChain([{command: "function test:items", dimension: "minecraft:overworld", pos: [0, 0, 0], kind: "impulse", facing: "south",
      conditional: false, auto: true, trackOutput: false}], {parser, mappings, blockDefaults: () => undefined}, fixedJavaVersion, "snbt", state, new Map([[command, command]]));
  };
  expect(compile("inventory_changed", "test:reward")).toMatchObject({deferred: "trigger", chain: {deferred: true}});
  expect(compile("inventory_changed")).toMatchObject({deferred: false});
  expect(compile("player_killed_entity", "test:reward")).toMatchObject({deferred: false});
  for (const targets of ["@e", "@e[type=cow]", "@e[type=!item]"]) expect(compile("player_killed_entity", "test:reward", `kill ${targets}`)).toMatchObject({deferred: "trigger"});
  // No player gets the credit for a dropped item.
  expect(compile("player_killed_entity", "test:reward", "kill @e[type=item,limit=1]")).toMatchObject({deferred: false});
});

it("fails what neither the runtime nor BE can run instead of rejecting the chain, unless a later step uses it (#747)", () => {
  const tree = structuredClone(readTree);
  tree.children!.execute!.children!.store = {type: "literal", children: {success: {type: "literal", children: {score: {type: "literal", children: {
    targets: {type: "argument", parser: "minecraft:score_holder", properties: {amount: "multiple"}, children: {
      objective: {type: "argument", parser: "minecraft:objective", redirect: ["execute"]},
    }},
  }}}}}};
  const parser = new CommandParser(tree, {textFormat: "snbt"});
  const mappings = new MappingLookup({
    schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks: [], items: [],
  });
  const parse = (source: string) => {
    const parsed = parser.parse(source);
    if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
    return toCommandIR(source, parsed.nodes);
  };
  const functions = new RuntimeState();
  const undelegated = "say undelegated";
  const unsupported = "execute if entity @e[nbt={inGround:1b}] run scoreboard players set #in flag 1";
  functions.functions.set("t:fx", [undelegated, unsupported, "say delegated", "scoreboard players set #after flag 1"].map(parse));
  functions.functions.set("t:stored", [parse(`execute store success score #s flag run ${undelegated}`)]);
  // A macro line keeps its parsed sample; the runtime instantiates and delegates it (#452).
  functions.functions.set("t:macro", [{...parse("setblock 1 2 3 minecraft:stone"), macro: {version: fixedJavaVersion, textFormat: "snbt", arguments: []}}]);
  const native = new Map([["say delegated", "say delegated"]]);
  const at = (z: number) => ({dimension: "minecraft:overworld", pos: [0, 0, z] as [number, number, number]});
  const compile = (...commands: string[]) => compileRuntimeChain(commands.map((command, z) => ({
    ...at(z), kind: z ? "chain" as const : "impulse" as const, facing: "south" as const,
    conditional: command.startsWith("?"), auto: true, trackOutput: false, command: command.replace(/^\?/, ""),
  })) as Parameters<typeof compileRuntimeChain>[0], {parser, mappings, blockDefaults: () => undefined}, fixedJavaVersion, "snbt", functions, native);

  // Called function lines fail like data pack execution. The data pack report names them, not the chain.
  expect(compile("function t:fx")).toMatchObject({deferred: false, skipped: [], chain: {nativeCommands: [["say delegated", "say delegated"]]}});
  expect(compile("function t:macro")).toMatchObject({deferred: "macro", skipped: [], chain: {deferred: true}});
  // A later block or store that uses the outcome still rejects the chain.
  expect(compile("function t:fx", "?scoreboard players set #ok flag 1")).toMatchObject({at: at(0), reason: "ランタイム実行・BE への委譲ともに未対応: say"});
  // A function hands on only what it returns, so a macro line matters to the caller only as a `return` (#1638).
  expect(compile("function t:macro", "?scoreboard players set #ok flag 1")).toMatchObject({deferred: "macro", skipped: []});
  expect(compile("function t:stored")).toMatchObject({at: at(0), reason: "ランタイム実行・BE への委譲ともに未対応: say"});

  // A block of a longer chain fails and is reported; the other blocks run.
  const write = "setblock 1 2 3 minecraft:stone";
  expect(compile("scoreboard players set #a flag 1", write, "scoreboard players set #b flag 1", unsupported)).toMatchObject({
    deferred: false,
    skipped: [{at: at(1), reason: "ランタイム実行・BE への委譲ともに未対応: setblock"}, {at: at(3), reason: expect.stringMatching(/^unsupported entity NBT/)}],
    chain: {blocks: [{command: expect.any(String)}, {command: expect.any(String)}, {command: expect.any(String)}, {command: expect.any(String)}]},
  });
  expect(compile("scoreboard players set #a flag 1", write, "?scoreboard players set #b flag 1"))
    .toEqual({at: at(1), reason: "ランタイム実行・BE への委譲ともに未対応: setblock"});
  expect(compile(`execute store success score #s flag run ${write}`, "scoreboard players set #b flag 1"))
    .toEqual({at: at(0), reason: "ランタイム実行・BE への委譲ともに未対応: setblock"});
  // A lone block, or a chain of blocks that all fail, stays unsupported.
  expect(compile(write)).toEqual({at: at(0), reason: "ランタイム実行・BE への委譲ともに未対応: setblock"});
  expect(compile(write, "")).toEqual({at: at(0), reason: "ランタイム実行・BE への委譲ともに未対応: setblock"});
});

it("keeps a chain whose functions call a missing function or store numbers in entity data (#1379)", () => {
  const tree = structuredClone(readTree);
  const execute = tree.children!.execute!.children!;
  const path = {type: "argument" as const, parser: "minecraft:nbt_path", children: {byte: {type: "literal" as const, children: {
    scale: {type: "argument" as const, parser: "brigadier:double", redirect: ["execute"]},
  }}}};
  execute.store = {type: "literal", children: {result: {type: "literal", children: {
    score: {type: "literal", children: {targets: {type: "argument", parser: "minecraft:score_holder", properties: {amount: "multiple"}, children: {
      objective: {type: "argument", parser: "minecraft:objective", redirect: ["execute"]},
    }}}},
    entity: {type: "literal", children: {target: {type: "argument", parser: "minecraft:entity", properties: {amount: "single", type: "entities"}, children: {path}}}},
  }}}};
  const parser = new CommandParser(tree, {textFormat: "snbt"});
  const mappings = new MappingLookup({
    schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks: [], items: [],
  });
  const parse = (source: string) => {
    const parsed = parser.parse(source);
    if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
    return toCommandIR(source, parsed.nodes);
  };
  const score = "scoreboard players set #a flag 1", stored = "execute store result score #s flag run ";
  const functions = new RuntimeState();
  const define = (id: string, ...lines: string[]) => functions.functions.set(id, lines.map(parse));
  define("t:calls", "function t:none", score, "function #t:none", score);
  define("t:stores", `${stored}function t:none`, score);
  define("t:omitted", "function t:left_out", score);
  define("t:stores_omitted", `${stored}function t:left_out`);
  define("t:data", `execute store result entity @s data.count byte 0.1 run ${score}`, score);
  define("t:whole", `execute store result entity @s data byte 1 run ${score}`, score);
  const omitted = new Set(["t:left_out", "#t:left_out"]);
  const at = (z: number) => ({dimension: "minecraft:overworld", pos: [0, 0, z] as [number, number, number]});
  const compile = (...commands: string[]) => compileRuntimeChain(commands.map((command, z) => ({
    ...at(z), kind: z ? "chain" as const : "impulse" as const, facing: "south" as const,
    conditional: command.startsWith("?"), auto: true, trackOutput: false, command: command.replace(/^\?/, ""),
  })) as Parameters<typeof compileRuntimeChain>[0], {parser, mappings, blockDefaults: () => undefined}, fixedJavaVersion, "snbt", functions, new Map(), undefined, undefined, omitted);

  // The call fails in Java too, so whatever uses its outcome sees the same failure.
  for (const id of ["t:calls", "t:stores"]) expect(compile(`function ${id}`), id).toMatchObject({deferred: false, skipped: []});
  expect(compile("function t:none", `?${score}`, score)).toMatchObject({skipped: [{at: at(0), reason: "呼び出し先の関数が見つからない: t:none"}]});
  expect(compile("function t:none")).toEqual({at: at(0), reason: "呼び出し先の関数が見つからない: t:none"});
  // Java may run a function the converter left out: its line fails alone only when nothing uses the outcome.
  expect(compile("function t:omitted")).toMatchObject({deferred: false, skipped: []});
  expect(compile("function t:stores_omitted")).toEqual({at: at(0), reason: "呼び出し先の関数が変換から除外されている: t:left_out"});
  expect(compile("function #t:left_out", `?${score}`)).toEqual({at: at(0), reason: "呼び出し先の関数タグが変換から除外されている: #t:left_out"});
  // The runtime writes a number inside the custom data, but not in place of all of it.
  expect(compile("function t:data")).toMatchObject({deferred: "nbt", skipped: []});
  expect(compile("function t:whole")).toMatchObject({reason: expect.stringMatching(/^unsupported entity NBT: numeric stores need/)});
});

it("keeps a chain whose functions have lines without a current form unless a later step needs their outcome (#1384)", () => {
  const tree = structuredClone(readTree);
  tree.children!.execute!.children!.store = {type: "literal", children: {result: {type: "literal", children: {score: {type: "literal", children: {
    targets: {type: "argument", parser: "minecraft:score_holder", properties: {amount: "multiple"}, children: {
      objective: {type: "argument", parser: "minecraft:objective", redirect: ["execute"]},
    }},
  }}}}}};
  tree.children!.execute!.children!.if!.children!.function = {type: "literal", children: {name: {type: "argument", parser: "minecraft:function", redirect: ["execute"]}}};
  const parser = new CommandParser(tree, {textFormat: "snbt"});
  const mappings = new MappingLookup({
    schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks: [], items: [],
  });
  const parse = (source: string) => {
    const parsed = parser.parse(source);
    if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
    return toCommandIR(source, parsed.nodes);
  };
  const score = "scoreboard players set #a flag 1", stored = "execute store result score #s flag run ";
  // The shape that `unconvertedLine` gives a rejected line, with the outcomes it leaves unknown.
  const lost = (...outcomes: string[]): CommandIR => ({source: "old", context: [{kind: "unconverted", nodes: outcomes.map(name => ({kind: "literal", name, start: 0, end: 3}))}]});
  const functions = new RuntimeState();
  functions.functions.set("t:plain", [lost(), parse(score)]);
  functions.functions.set("t:returns", [lost("return"), parse(score)]);
  functions.functions.set("t:return_run", [{source: "old", context: [], command: {name: "return", nodes: [], run: lost("return")}}]);
  functions.functions.set("t:stores", [lost("store"), parse(score)]);
  functions.functions.set("t:reads", [parse(`${stored}function t:returns`)]);
  const at = (z: number) => ({dimension: "minecraft:overworld", pos: [0, 0, z] as [number, number, number]});
  const compile = (...commands: string[]) => compileRuntimeChain(commands.map((command, z) => ({
    ...at(z), kind: z ? "chain" as const : "impulse" as const, facing: "south" as const,
    conditional: command.startsWith("?"), auto: true, trackOutput: false, command: command.replace(/^\?/, ""),
  })) as Parameters<typeof compileRuntimeChain>[0], {parser, mappings, blockDefaults: () => undefined}, fixedJavaVersion, "snbt", functions, new Map());

  const rejected = {at: at(0), reason: unconvertedOutcome};
  // Nothing uses what the lines return.
  for (const id of ["t:plain", "t:returns", "t:return_run"]) expect(compile(`function ${id}`), id).toMatchObject({deferred: false, skipped: []});
  // A line that cannot end its function does not change what the function returns.
  expect(compile("function t:plain", `?${score}`)).toMatchObject({deferred: false, skipped: []});
  expect(compile(`${stored}function t:plain`)).toMatchObject({deferred: false, skipped: []});
  for (const id of ["t:returns", "t:return_run"]) {
    expect(compile(`function ${id}`, `?${score}`), id).toEqual(rejected);
    expect(compile(`${stored}function ${id}`), id).toEqual(rejected);
    expect(compile(`execute if function ${id} run ${score}`), id).toEqual(rejected);
  }
  expect(compile("function t:reads")).toEqual(rejected);
  // The score keeps its old value, which later lines may read.
  expect(compile("function t:stores")).toEqual(rejected);
});

it("follows functions that call themselves and rejects only the outcomes the runtime cannot tell (#1340)", () => {
  const tree = structuredClone(readTree);
  tree.children!.execute!.children!.store = {type: "literal", children: {result: {type: "literal", children: {score: {type: "literal", children: {
    targets: {type: "argument", parser: "minecraft:score_holder", properties: {amount: "multiple"}, children: {
      objective: {type: "argument", parser: "minecraft:objective", redirect: ["execute"]},
    }},
  }}}}}};
  const parser = new CommandParser(tree, {textFormat: "snbt"});
  const mappings = new MappingLookup({
    schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks: [], items: [],
  });
  const parse = (source: string) => {
    const parsed = parser.parse(source);
    if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
    return toCommandIR(source, parsed.nodes);
  };
  const say = "say delegated", summon = "summon minecraft:armor_stand 1 2 3";
  const score = "scoreboard players set #a flag 1", read = "scoreboard players set @e[type=armor_stand] flag 0";
  const again = (id: string) => `execute if entity @e[tag=go] run function ${id}`;
  const functions = new RuntimeState();
  const define = (id: string, ...lines: string[]) => functions.functions.set(id, lines.map(parse));
  define("t:scores", score, again("t:scores"));
  define("t:say", say, again("t:say"));
  define("t:unwritten", read, "function t:unwritten");
  // The inner call summons before the outer call reads.
  define("t:unwound", "function t:unwound", read, summon);
  define("t:ping", "function t:pong", summon);
  define("t:pong", "function t:ping", read);
  define("t:stored", say, "execute store result score #s flag run function t:stored");
  define("t:macro", again("t:macro"));
  functions.functions.get("t:macro")!.push({source: "return 1", context: [], command: {name: "return", nodes: [], run: {source: "return run team list", context: [], command: {name: "team", nodes: []}}}, macro: {version: fixedJavaVersion, textFormat: "snbt", arguments: []}});
  // Every function calls every other one, so following each path would not end.
  const mesh = Array.from({length: 24}, (_, index) => `t:mesh${index}`);
  for (const id of mesh) define(id, ...mesh.map(again));
  const native = new Map([[say, say], [summon, summon]]);
  const compile = (...commands: string[]) => compileRuntimeChain(commands.map((command, z) => ({
    dimension: "minecraft:overworld", pos: [0, 0, z], kind: z ? "chain" : "impulse", facing: "south",
    conditional: command.startsWith("?"), auto: true, trackOutput: false, command: command.replace(/^\?/, ""),
  })) as Parameters<typeof compileRuntimeChain>[0], {parser, mappings, blockDefaults: () => undefined}, fixedJavaVersion, "snbt", functions, native);

  for (const id of ["t:scores", "t:say", "t:unwritten", "t:mesh0"]) expect(compile(`function ${id}`), id).toMatchObject({deferred: false, skipped: []});
  for (const id of ["t:unwound", "t:ping", "t:pong"]) expect(compile(`function ${id}`), id).toMatchObject({deferred: "reads"});
  expect(compile("function t:macro")).toMatchObject({deferred: "macro"});

  // The runtime knows the outcome of its own commands, and BE reports a delegated success in the writable phase.
  const conditional = "?scoreboard players set #ok flag 1";
  expect(compile("function t:scores", conditional)).toMatchObject({deferred: false, skipped: []});
  expect(compile("function t:say", conditional)).toMatchObject({deferred: "success", skipped: []});
  expect(compile("execute store result score #s flag run function t:scores")).toMatchObject({deferred: false, skipped: []});
  // Neither knows a delegated result or what a macro line returns. The inner call consumes more than the outer one.
  expect(compile("execute store result score #s flag run function t:say")).toMatchObject({reason: delegatedResult});
  expect(compile("function t:stored")).toMatchObject({reason: delegatedResult});
  expect(compile("function t:macro", conditional)).toMatchObject({reason: expect.stringMatching(/^呼び出し先のマクロ命令の結果/)});
});

it("skips unsupported runtime-owned commands instead of delegating them to BE (#771)", () => {
  const tree = structuredClone(readTree);
  tree.children!.scoreboard!.children!.players!.children!.list = {type: "literal", children: {target: {
    type: "argument", parser: "minecraft:score_holder", properties: {amount: "single"}, executable: true,
  }}};
  tree.children!.execute!.children!.in = {type: "literal", children: {dimension: {type: "argument", parser: "minecraft:dimension", redirect: ["execute"]}}};
  const parser = new CommandParser(tree, {textFormat: "snbt"});
  const mappings = new MappingLookup({
    schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks: [], items: [],
  });
  const list = "scoreboard players list *", summon = "summon minecraft:zombie";
  const at = (z: number) => ({dimension: "minecraft:overworld", pos: [0, 0, z] as [number, number, number]});
  const compile = (...commands: string[]) => compileRuntimeChain(commands.map((command, z) => ({
    ...at(z), kind: z ? "chain" as const : "impulse" as const, facing: "south" as const,
    conditional: false, auto: true, trackOutput: false, command,
  })) as Parameters<typeof compileRuntimeChain>[0], {parser, mappings, blockDefaults: () => undefined}, fixedJavaVersion, "snbt",
  new RuntimeState(), new Map(), new LecternStructures());

  // BE could run the list, but the runtime owns scores and must not delegate it.
  const result = compile("scoreboard players set #a flag 1", list, "say after");
  expect(result).toMatchObject({skipped: [{at: at(1), reason: "unsupported runtime command: scoreboard: unsupported score form"}], chain: {nativeCommands: [["say after", "say after"]]}});
  expect(compile(list)).toEqual({at: at(0), reason: "unsupported runtime command: scoreboard: unsupported score form"});
  // BE would reject the delegated line when it runs (#656).
  expect(compile("execute in demo:room run say x", "say after")).toMatchObject({skipped: [{at: at(0), reason: "unsupported dimension: demo:room"}], chain: {nativeCommands: [["say after", "say after"]]}});
  // Commands the runtime delegates on purpose still reach BE.
  expect(compile("scoreboard players set #a flag 1", summon)).toMatchObject({skipped: [], chain: {nativeCommands: [[summon, "summon zombie"]]}});
});

it("fails an unparsable, sign or lectern block of a longer chain instead of rejecting the chain (#760)", () => {
  const parser = new CommandParser(readTree, {textFormat: "snbt"});
  const mappings = new MappingLookup({
    schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks: [], items: [],
  });
  const at = (z: number) => ({dimension: "minecraft:overworld", pos: [0, 0, z] as [number, number, number]});
  const compile = (...commands: string[]) => compileRuntimeChain(commands.map((command, z) => ({
    ...at(z), kind: z ? "chain" as const : "impulse" as const, facing: "south" as const,
    conditional: command.startsWith("?"), auto: true, trackOutput: false, command: command.replace(/^\?/, ""),
  })) as Parameters<typeof compileRuntimeChain>[0], {parser, mappings, blockDefaults: () => undefined}, fixedJavaVersion, "snbt",
  new RuntimeState(), new Map(), new LecternStructures());
  const score = (name: string) => `scoreboard players set #${name} flag 1`;
  // BE notation left by the author, a sign without a BE block state, and a lectern without has_book=true.
  const invalid = "playsound random.orb @p ~~~ 5 1";
  const sign = `setblock 1 2 3 minecraft:oak_sign{front_text:{messages:['"a"','""','""','""']}}`;
  const lectern = "setblock 1 2 3 minecraft:lectern{Book:{id:\"minecraft:written_book\"}}";
  const parseReason = expect.stringMatching(/^Java コマンドを解析できない: /);
  const signReason = expect.stringMatching(/^看板の配置を変換できない: /);
  const lecternReason = "書見台の本の設置には has_book=true と非通電の状態が必要";

  const result = compile(invalid, score("a"), sign, score("b"), lectern, score("c"));
  expect(result).toMatchObject({
    deferred: false,
    skipped: [{at: at(0), reason: parseReason}, {at: at(2), reason: signReason}, {at: at(4), reason: lecternReason}],
  });
  if (!("chain" in result)) throw Error("rejected");
  // Unparsable and sign steps carry no command, so they fail at run time like an empty block. A lectern keeps its
  // command, whose BE rewrite is unsupported, so it fails as an undelegated line (#747).
  expect(result.chain.blocks.map(block => block.command !== undefined)).toEqual([false, true, false, true, true, true]);
  expect(result.chain.nativeCommands).toEqual([]);

  // Java fails an unparsable block deterministically, so a following conditional block may consume it.
  expect(compile(score("a"), invalid, `?${score("b")}`)).toMatchObject({skipped: [{at: at(1), reason: parseReason}]});
  // A sign or lectern would succeed in Java, so a conditional block after it still rejects the chain.
  expect(compile(score("a"), sign, `?${score("b")}`)).toEqual({at: at(1), reason: signReason});
  expect(compile(score("a"), lectern, `?${score("b")}`)).toEqual({at: at(1), reason: lecternReason});
  // A lone block, or a chain of blocks that all fail, stays unsupported.
  expect(compile(invalid)).toEqual({at: at(0), reason: parseReason});
  expect(compile(sign)).toEqual({at: at(0), reason: signReason});
  expect(compile(lectern)).toEqual({at: at(0), reason: lecternReason});
  expect(compile(invalid, "", sign, lectern)).toEqual({at: at(0), reason: parseReason});
});

it("keeps runtime chains when a function tag names a function the conversion omitted (#630)", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-chains-"));
  try {
    const region = join(dir, "region");
    mkdirSync(region);
    writeFileSync(join(dir, "level.dat"), gzipSync(writeNbt({ name: "", tag: nbt.compound({
      Data: nbt.compound({ DataVersion: nbt.int(fixedJavaDataVersion) }),
    }) }, "java")));
    const tree: CommandTreeNode = { type: "root", children: {
      return: { type: "literal", children: { value: { type: "argument", parser: "brigadier:integer", executable: true } } },
    } };
    const commandsJson = join(dir, "commands.json");
    const blocksJson = join(dir, "blocks.json");
    writeFileSync(commandsJson, JSON.stringify(tree));
    writeFileSync(blocksJson, "{}");
    writeRegion(region, 0, [{ x: 0, z: 0, command: "return 1", facing: "south" }]);
    const mappings = new MappingLookup({
      schemaVersion: 1, source: { repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {} }, blocks: [], items: [],
    });
    const {report, runtimeChains} = prepareWorldCommands(dir, { commandsJson, blocksJson, mappingsJson: "" }, mappings, {
      datapacks: { schemaVersion: 1, packs: [{ functions: {}, tags: { "minecraft:load": { values: ["demo:omitted"] } } }] }, nativeCommands: [],
    });
    expect(report.chains).toEqual([expect.objectContaining({ status: "runtime", launcherId: "chain@0" })]);
    expect(Object.keys(runtimeChains)).toEqual(["chain@0"]);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

it("runs container NBT in the writable phase and names unsupported paths (#889)", () => {
  const position = {children: {pos: {type: "argument" as const, parser: "minecraft:block_pos", children: {path: {type: "argument" as const, parser: "minecraft:nbt_path", executable: true, redirect: ["execute"]}}}}};
  const literal = (children: NonNullable<CommandTreeNode["children"]>): CommandTreeNode => ({type: "literal", children});
  const parser = new CommandParser({type: "root", children: {
    scoreboard: readTree.children!.scoreboard!,
    data: literal({get: literal({block: {type: "literal", ...position}}), remove: literal({block: {type: "literal", ...position}})}),
    execute: literal({run: {type: "literal"}, if: literal({data: literal({block: {type: "literal", ...position}})})}),
  }}, {textFormat: "snbt"});
  const mappings = new MappingLookup({
    schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks: [], items: [],
  });
  const compile = (...commands: string[]) => compileRuntimeChain(commands.map((command, z) => ({
    dimension: "minecraft:overworld", pos: [0, 0, z], kind: z ? "chain" : "impulse", facing: "south",
    conditional: false, auto: true, trackOutput: false, command,
  })) as Parameters<typeof compileRuntimeChain>[0], {parser, mappings, blockDefaults: () => undefined}, fixedJavaVersion, "snbt",
  new RuntimeState(), new Map(), new LecternStructures());
  const score = "scoreboard players set #a flag 1";
  for (const line of ["data remove block 1 2 3 Items[0]", "data get block 1 2 3 Items", `execute if data block 1 2 3 Items[0] run ${score}`]) {
    expect(compile(line, score), line).toMatchObject({deferred: "nbt", skipped: []});
  }
  expect(compile(score, "data remove block 1 2 3 Lock")).toMatchObject({skipped: [{reason: "unsupported block NBT: block key Lock cannot be written"}]});
  expect(compile(`execute if data block 1 2 3 BurnTime run ${score}`)).toMatchObject({reason: "unsupported block NBT: block key BurnTime is not exposed"});
  expect(compile("data get block 1 2 3 Items[{id:\"a:b\"}]")).toMatchObject({reason: "unsupported block NBT: no unambiguous Bedrock item mapping for a:b"});
});

it("runs loot lines in the writable phase and names unknown tables and other sources (#894)", () => {
  const literal = (children: NonNullable<CommandTreeNode["children"]>): CommandTreeNode => ({type: "literal", children});
  const table: CommandTreeNode = {type: "argument", parser: "minecraft:loot_table", executable: true};
  const source = {pos: {type: "argument" as const, parser: "minecraft:vec3", children: {
    loot: literal({loot_table: table}),
    mine: literal({pos: {type: "argument", parser: "minecraft:block_pos", executable: true}}),
  }}};
  const parser = new CommandParser({type: "root", children: {scoreboard: readTree.children!.scoreboard!, loot: literal({spawn: literal(source)})}}, {textFormat: "snbt"});
  const mappings = new MappingLookup({
    schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks: [], items: [],
  });
  const state = new RuntimeState();
  state.lootTables.set("demo:chest", {pools: []});
  const compile = (...commands: string[]) => compileRuntimeChain(commands.map((command, z) => ({
    dimension: "minecraft:overworld", pos: [0, 0, z], kind: z ? "chain" : "impulse", facing: "south",
    conditional: false, auto: true, trackOutput: false, command,
  })) as Parameters<typeof compileRuntimeChain>[0], {parser, mappings, blockDefaults: () => undefined}, fixedJavaVersion, "snbt",
  state, new Map(), new LecternStructures());
  const score = "scoreboard players set #a flag 1";
  expect(compile("loot spawn 1 2 3 loot demo:chest", score)).toMatchObject({deferred: "nbt", skipped: []});
  expect(compile(score, "loot spawn 1 2 3 loot demo:none")).toMatchObject({skipped: [{reason: "ルートテーブル demo:none がデータパックにない"}]});
  expect(compile(score, "loot spawn 1 2 3 mine 1 2 3")).toMatchObject({skipped: [{reason: "loot の入力 mine は未対応"}]});
});

it("runs chains that can power a LOAD block in the runtime and reports those it cannot run (#1048)", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-chains-"));
  try {
    const region = join(dir, "region");
    mkdirSync(region);
    writeFileSync(join(dir, "level.dat"), gzipSync(writeNbt({ name: "", tag: nbt.compound({Data: nbt.compound({DataVersion: nbt.int(fixedJavaDataVersion)})}) }, "java")));
    const position = (name: string, next: CommandTreeNode): CommandTreeNode => ({type: "literal", children: {[name]: next}});
    const pos = (more: Partial<CommandTreeNode>): CommandTreeNode => ({type: "argument", parser: "minecraft:block_pos", ...more} as CommandTreeNode);
    const tree: CommandTreeNode = {type: "root", children: {
      say: {type: "literal", children: {message: {type: "argument", parser: "minecraft:message", executable: true}}},
      clone: position("begin", pos({children: {end: pos({children: {destination: pos({executable: true})}})}})),
    }};
    const commandsJson = join(dir, "commands.json"), blocksJson = join(dir, "blocks.json");
    writeFileSync(commandsJson, JSON.stringify(tree));
    writeFileSync(blocksJson, "{}");
    const clone = "clone 1 0 1 1 0 1 9 1 511";
    writeRegion(region, 31, [
      {x: 0, z: 511, command: clone, facing: "south"},
      {x: 2, z: 511, command: clone, facing: "south"},
      {x: 4, z: 511, command: "say native", facing: "south"},
      {x: 9, z: 511, command: "", facing: "south", block: {name: "minecraft:structure_block", properties: {mode: "load"}},
        entity: {id: nbt.string("minecraft:structure_block"), mode: nbt.string("LOAD"), name: nbt.string("probe:a")}},
    ]);
    // Its back is not the block that ran before it.
    writeRegion(region, 32, [{x: 2, z: 512, command: "say turned", facing: "east", chain: true, conditional: true}]);
    const mappings = new MappingLookup({schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks: [], items: []});
    const {report, loadBlocks} = prepareWorldCommands(dir, {commandsJson, blocksJson, mappingsJson: ""}, mappings, {
      datapacks: {schemaVersion: 1, packs: []}, nativeCommands: [], placeTemplate: () => ({reason: "unused"}),
    });
    expect(report.chains.map(({status}) => status)).toEqual(["runtime", "native", "native"]);
    expect(report.loadBlocks).toEqual([{kind: "trigger", where: "minecraft:overworld 2 0 511", subject: clone, reason: expect.stringContaining("条件付きブロック")}]);
    expect(loadBlocks).toEqual([["minecraft:overworld 9 0 511", expect.objectContaining({name: "probe:a"})]]);
    // Bedrock must not load the template a second time.
    const saved = blockEntities(new JavaWorld(dir).chunk("minecraft:overworld", 0, 31)!).map(nbtToPlain);
    expect(saved).toContainEqual(expect.objectContaining({id: "minecraft:structure_block", name: ""}));
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

it("gives the runtime the chains that place a button whose facing a condition names (#1341)", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-facings-"));
  try {
    mkdirSync(join(dir, "region"));
    writeFileSync(join(dir, "level.dat"), gzipSync(writeNbt({ name: "", tag: nbt.compound({ Data: nbt.compound({ DataVersion: nbt.int(fixedJavaDataVersion) }) }) }, "java")));
    const argument = (parser: string, rest: Partial<CommandTreeNode>): CommandTreeNode => ({ type: "argument", parser, ...rest });
    const tree: CommandTreeNode = { type: "root", children: {
      setblock: { type: "literal", children: { pos: argument("minecraft:block_pos", { children: { block: argument("minecraft:block_state", { executable: true }) } }) } },
      execute: { type: "literal", children: { if: { type: "literal", children: { block: { type: "literal", children: {
        pos: argument("minecraft:block_pos", { children: { block: argument("minecraft:block_predicate", { executable: true }) } }) } } } } } },
    } };
    const commandsJson = join(dir, "commands.json"), blocksJson = join(dir, "blocks.json");
    writeFileSync(commandsJson, JSON.stringify(tree));
    writeFileSync(blocksJson, "{}");
    const states = (face: string, facing: string) => ({ face, facing, powered: "false" });
    const mappings = new MappingLookup({
      schemaVersion: 1, source: { repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {} }, items: [],
      blocks: [{ java: { id: "minecraft:stone", states: {} }, bedrock: { id: "minecraft:stone", states: {} } }, ...["north", "south", "west", "east"].map(facing => (
        { java: { id: "minecraft:stone_button", states: states("floor", facing) }, bedrock: { id: "minecraft:stone_button", states: { button_pressed_bit: false, facing_direction: 1 } } }))],
    });
    const convert = (condition: string) => {
      writeRegion(join(dir, "region"), 0, [
        { x: 0, z: 5, command: `execute if block 9 0 9 stone_button[${condition}]`, facing: "south" },
        { x: 2, z: 5, command: "setblock 9 0 9 stone_button[face=floor,facing=east,powered=false]", facing: "south" },
        { x: 4, z: 5, command: "setblock 9 0 9 stone", facing: "south" },
        { x: 9, z: 9, command: "", facing: undefined, block: { name: "minecraft:stone_button", properties: states("floor", "west") } },
      ]);
      const {report, remembered} = prepareWorldCommands(dir, { commandsJson, blocksJson, mappingsJson: "" }, mappings, { datapacks: { schemaVersion: 1, packs: [] }, nativeCommands: [] });
      return { remembered, chains: Object.fromEntries(report.chains.map(chain => [chain.head.pos[0], [chain.status, chain.reason]])) };
    };
    expect(convert("face=floor,facing=south")).toMatchObject({
      remembered: { types: [["minecraft:stone_button", "minecraft:stone_button"]], saved: [["minecraft:overworld", [9, 0, 9, 2]]] },
      chains: { 0: ["runtime", expect.anything()], 2: ["runtime", expect.stringContaining("向きを覚える")], 4: ["native", expect.anything()] },
    });
    const without = convert("face=floor");
    expect(without.remembered).toBeUndefined();
    expect(without.chains[2]).toEqual(["native", expect.anything()]);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

it("lists every line that stops an unsupported chain, where the reason is only the first (#1385)", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-stops-"));
  try {
    mkdirSync(join(dir, "region"));
    writeFileSync(join(dir, "level.dat"), gzipSync(writeNbt({ name: "", tag: nbt.compound({ Data: nbt.compound({ DataVersion: nbt.int(fixedJavaDataVersion) }) }) }, "java")));
    const tree = structuredClone(readTree);
    const children = tree.children!;
    children.function = { type: "literal", children: { name: { type: "argument", parser: "minecraft:function", executable: true } } };
    children.execute!.children!.store = { type: "literal", children: { result: { type: "literal", children: { score: { type: "literal", children: {
      targets: { type: "argument", parser: "minecraft:score_holder", properties: { amount: "multiple" }, children: {
        objective: { type: "argument", parser: "minecraft:objective", redirect: ["execute"] },
      } },
    } } } } } };
    const commandsJson = join(dir, "commands.json"), blocksJson = join(dir, "blocks.json");
    writeFileSync(commandsJson, JSON.stringify(tree));
    writeFileSync(blocksJson, "{}");
    const mappings = new MappingLookup({ schemaVersion: 1, source: { repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {} }, blocks: [], items: [] });
    const parser = new CommandParser(tree, { textFormat: "snbt" });
    const encode = (source: string) => {
      const parsed = parser.parse(source);
      if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
      return serializeCommandIR({ grammarVersion: fixedJavaVersion, textFormat: "snbt", ir: toCommandIR(source, parsed.nodes) });
    };
    const score = "scoreboard players set #a flag 1", stored = "execute store result score #s flag run ";
    const functions = (sources: Record<string, string[]>) => Object.fromEntries(Object.entries(sources).map(([id, lines]) => [id, lines.map(encode)]));
    const omitted = (id: string) => `呼び出し先の関数が変換から除外されている: ${id}`;
    const convert = (first: string) => {
      writeRegion(join(dir, "region"), 0, [
        { x: 0, z: 0, command: first, facing: "south" },
        { x: 0, z: 1, command: "function t:sub", facing: "south", chain: true },
        { x: 0, z: 2, command: `${stored}function t:gone`, facing: "south", chain: true },
      ]);
      return prepareWorldCommands(dir, { commandsJson, blocksJson, mappingsJson: "" }, mappings, {
        nativeCommands: [[`${stored}say hi`, "say hi"]], omittedFunctions: new Set(["t:gone", "t:left"]),
        datapacks: { schemaVersion: 1, packs: [{ tags: {},
          functions: functions({
            "t:main": [score, `${stored}say hi`, "function t:sub", `${stored}function t:gone`],
            // Reached twice, and calls itself.
            "t:sub": [`${stored}function t:left`, "function t:sub", score],
            "t:long": [...Array.from({ length: chainStopLimit + 20 }, () => `${stored}say hi`), "function t:sub"],
          }),
          // Comments and blank lines leave gaps.
          functionLines: { "t:main": [[0, 2], [2, 7]] },
        }] },
      }).report.chains;
    };
    const at = (z: number) => ({ dimension: "minecraft:overworld", pos: [0, 0, z] });
    const [chain, ...others] = convert("function t:main");
    expect(others).toEqual([]);
    expect(chain).toEqual({
      head: at(0), blocks: [[0, 0, 0], [0, 0, 1], [0, 0, 2]], status: "unsupported", reason: delegatedResult, at: at(0),
      stops: { note: chainStopNote, total: 4, lines: [
        { at: at(0), function: "t:main", line: 3, reason: delegatedResult },
        { at: at(0), function: "t:sub", line: 1, reason: omitted("t:left") },
        { at: at(0), function: "t:main", line: 8, reason: omitted("t:gone") },
        { at: at(2), reason: omitted("t:gone") },
      ] },
    });

    // Past the limit, the list still has a line of each reason.
    const { total, lines } = convert("function t:long")[0]!.stops!;
    expect([total, lines.length]).toEqual([chainStopLimit + 22, chainStopLimit]);
    expect(lines.slice(-3)).toEqual([
      { at: at(0), function: "t:long", line: chainStopLimit - 2, reason: delegatedResult },
      { at: at(0), function: "t:sub", line: 1, reason: omitted("t:left") },
      { at: at(2), reason: omitted("t:gone") },
    ]);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
