import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { blockEntities, CommandParser, deserializeCommandIR, nbtTextRuntimeReason, MappingLookup, nbt, nbtToPlain, serializeCommandIR, toCommandIR, writeNbt, type CommandBlockInfo, type CommandTreeNode } from "@je2be/core";
import { expect, it } from "vitest";
import { deferredReads } from "./command-chains.ts";
import { prepareWorldCommands } from "./command-rewrite.ts";
import { fixedJavaDataVersion, fixedJavaVersion } from "./java-grammars.ts";
import { JavaWorld } from "./java-world.ts";

type FixtureBlock = {
  x: number; z: number; command: string; facing: CommandBlockInfo["facing"];
  chain?: boolean; conditional?: boolean;
};

function writeRegion(dir: string, chunkZ: number, blocks: FixtureBlock[]) {
  const palette = [nbt.compound({ Name: nbt.string("minecraft:air") })];
  const states = new BigInt64Array(256);
  for (const [index, block] of blocks.entries()) {
    palette.push(nbt.compound({
      Name: nbt.string(block.chain ? "minecraft:chain_command_block" : "minecraft:command_block"),
      Properties: nbt.compound({ facing: nbt.string(block.facing!), conditional: nbt.string(String(!!block.conditional)) }),
    }));
    const i = (block.z % 16) * 16 + block.x;
    states[i >> 4] = states[i >> 4]! | (BigInt(index + 1) << BigInt((i % 16) * 4));
  }
  const body = writeNbt({ name: "", tag: nbt.compound({
    sections: nbt.list("compound", [nbt.compound({ Y: nbt.byte(0), block_states: nbt.compound({
      palette: nbt.list("compound", palette), data: { type: "longArray", value: states },
    }) })]),
    block_entities: nbt.list("compound", blocks.map(block => nbt.compound({
      id: nbt.string("minecraft:command_block"), x: nbt.int(block.x), y: nbt.int(0), z: nbt.int(block.z),
      Command: nbt.string(block.command), auto: nbt.byte(1), powered: nbt.byte(1), SuccessCount: nbt.int(2),
    }))),
  }) }, "java");
  const region = Buffer.alloc(3 * 4096);
  region.writeUInt32BE((2 << 8) | 1, (chunkZ % 32) * 32 * 4);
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
      { x: 8, z: 511, command: "return 1", facing: "south" },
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
      { head: site(2, 511), blocks: [[2, 0, 511], [2, 0, 512]], status: "unsupported",
        reason: expect.stringContaining("#93 の判断待ち"), at: site(2, 511) },
      { head: site(4, 511), blocks: [[4, 0, 511]], status: "native", reason: expect.stringContaining("BE コマンド") },
      { head: site(6, 511), blocks: [[6, 0, 511], [6, 0, 512], [7, 0, 512]], status: "unsupported", reason: expect.stringContaining("合流") },
      // nbt 成分のテキストは、ランタイムに回すべき理由をそのまま出す（#347）
      { head: site(8, 511), blocks: [[8, 0, 511], [8, 0, 512]], status: "unsupported", reason: nbtTextRuntimeReason, at: site(8, 512) },
      { head: site(10, 512), blocks: [[10, 0, 512], [11, 0, 512]], status: "unsupported", reason: expect.stringContaining("ループ") },
    ]);
    const chain = runtimeChains["chain@0"]!;
    expect(Object.keys(runtimeChains)).toEqual(["chain@0"]);
    expect(chain.nativeCommands).toEqual([["say delegated", "say delegated"]]);
    expect(deserializeCommandIR(chain.blocks[0]!.command!)).toMatchObject({ok: true, document: {ir: {source: "return 1"}}});
    const world = new JavaWorld(dir);
    const read = (chunkZ: number) => blockEntities(world.chunk("minecraft:overworld", 0, chunkZ)!).map(nbtToPlain);
    expect(read(31)).toEqual(expect.arrayContaining([
      expect.objectContaining({x: 0, Command: 'je2be:run "chain@0" ~ ~ ~ ^ ^ ^1 minecraft:overworld', auto: 1}),
      expect.objectContaining({x: 2, Command: "say guarded", auto: 1}),
    ]));
    expect(read(32)).toEqual(expect.arrayContaining([
      expect.objectContaining({x: 0, Command: "", auto: 0, powered: 0, SuccessCount: 0}),
      expect.objectContaining({x: 2, Command: "return 1", auto: 1}),
    ]));
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

const entities = (amount: string) => ({ type: "argument" as const, parser: "minecraft:entity", properties: { type: "entities", amount } });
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
      // nup01:system/area08/gimmick_1/2/reset と同じ形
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
    ]);
    // Only the chains that read after a delegation run whole in the writable phase.
    expect(report.chains.map(chain => runtimeChains[chain.launcherId!]!.deferred ?? false))
      .toEqual([true, false, false, false, true, false, true, true, false]);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
