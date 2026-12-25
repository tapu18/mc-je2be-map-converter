import { CommandParser, readLootTable, readPredicate, RuntimeState, serializeCommandIR, toCommandIR, type CommandBlockInfo, type CommandTreeNode } from "@je2be/core";
import { describe, expect, it } from "vitest";
import { detectChainHazards, type Comparator, type HazardInput } from "./chain-hazards.ts";
import type { ChainDecision } from "./command-chains.ts";
import { collectWarnings } from "./convert-report.ts";

// commands.json と同じ形の小さな木（本物の木での確認は packages/bridge/src/chain-hazards.servers.test.ts）
const arg = (parser: string, extra: Partial<CommandTreeNode> = {}): CommandTreeNode => ({ type: "argument", parser, ...extra });
const lit = (extra: Partial<CommandTreeNode> = {}): CommandTreeNode => ({ type: "literal", ...extra });
const entities = { type: "entities", amount: "multiple" };
const tail: Partial<CommandTreeNode> = { redirect: ["execute"] };
const holder = (children: Record<string, CommandTreeNode>) => arg("minecraft:score_holder", { children });
const ifScore = arg("minecraft:objective", { children: { matches: lit({ children: { range: arg("minecraft:int_range", { executable: true, ...tail }) } }) } });
const tree: CommandTreeNode = { type: "root", children: {
  say: lit({ children: { message: arg("minecraft:message", { executable: true }) } }),
  function: lit({ children: { name: arg("minecraft:function", { executable: true }) } }),
  tag: lit({ children: { targets: arg("minecraft:entity", { properties: entities, children: {
    add: lit({ children: { name: arg("brigadier:string", { executable: true, properties: { type: "word" } }) } }),
  } }) } }),
  scoreboard: lit({ children: { players: lit({ children: {
    set: lit({ children: { targets: holder({ objective: arg("minecraft:objective", { children: { score: arg("brigadier:integer", { executable: true }) } }) }) } }),
    get: lit({ children: { target: holder({ objective: arg("minecraft:objective", { executable: true }) }) } }),
  } }) } }),
  setblock: lit({ children: { pos: arg("minecraft:block_pos", { children: { block: arg("minecraft:block_state", { executable: true }) } }) } }),
  fill: lit({ children: { from: arg("minecraft:block_pos", { children: { to: arg("minecraft:block_pos", { children: { block: arg("minecraft:block_state", { executable: true }) } }) } }) } }),
  bossbar: lit({ children: {
    set: lit({ children: { id: arg("minecraft:resource_location", { children: { value: lit({ children: { value: arg("brigadier:integer", { executable: true }) } }) } }) } }),
    get: lit({ children: { id: arg("minecraft:resource_location", { children: { value: lit({ executable: true }) } }) } }),
  } }),
  data: lit({ children: {
    get: lit({ children: {
      storage: lit({ children: { target: arg("minecraft:resource_location", { executable: true }) } }),
      block: lit({ children: { target: arg("minecraft:block_pos", { executable: true, children: { path: arg("minecraft:nbt_path", { executable: true }) } }) } }),
      entity: lit({ children: { target: arg("minecraft:entity", { properties: entities, executable: true, children: { path: arg("minecraft:nbt_path", { executable: true }) } }) } }),
    } }),
    remove: lit({ children: { entity: lit({ children: { target: arg("minecraft:entity", { properties: entities, children: { path: arg("minecraft:nbt_path", { executable: true }) } }) } }) } }),
    modify: lit({ children: {
      block: lit({ children: { targetPos: arg("minecraft:block_pos", { children: { targetPath: arg("minecraft:nbt_path", { children: {
        set: lit({ children: { value: lit({ children: { value: arg("minecraft:nbt_tag", { executable: true }) } }) } }) } }) } }) } }),
      entity: lit({ children: { target: arg("minecraft:entity", { properties: entities, children: { targetPath: arg("minecraft:nbt_path", { children: {
        append: lit({ children: {
          value: lit({ children: { value: arg("minecraft:nbt_tag", { executable: true }) } }),
          from: lit({ children: { entity: lit({ children: { source: arg("minecraft:entity", { properties: entities, executable: true, children: { sourcePath: arg("minecraft:nbt_path", { executable: true }) } }) } }) } }),
        } }),
        set: lit({ children: { value: lit({ children: { value: arg("minecraft:nbt_tag", { executable: true }) } }) } }),
      } }) } }) } }),
      storage: lit({ children: { target: arg("minecraft:resource_location", { children: { targetPath: arg("minecraft:nbt_path", { children: {
        set: lit({ children: { from: lit({ children: { entity: lit({ children: { source: arg("minecraft:entity", { properties: entities, executable: true, children: {
          sourcePath: arg("minecraft:nbt_path", { executable: true }) } }) } }) } }) } }) } }) } }) } }),
    } }),
    merge: lit({ children: {
      entity: lit({ children: { target: arg("minecraft:entity", { properties: entities, children: { nbt: arg("minecraft:nbt_compound_tag", { executable: true }) } }) } }),
      block: lit({ children: { target: arg("minecraft:block_pos", { children: { nbt: arg("minecraft:nbt_compound_tag", { executable: true }) } }) } }),
      storage: lit({ children: { target: arg("minecraft:resource_location", { children: { nbt: arg("minecraft:nbt_compound_tag", { executable: true }) } }) } }),
    } }),
  } }),
  loot: lit({ children: { spawn: lit({ children: { targetPos: arg("minecraft:vec3", { children: { loot: lit({ children: {
    loot_table: arg("minecraft:loot_table", { executable: true }) } }) } }) } }) } }),
  execute: lit({ children: {
    as: lit({ children: { targets: arg("minecraft:entity", { properties: entities, ...tail }) } }),
    positioned: lit({ children: { pos: arg("minecraft:vec3", tail) } }),
    if: lit({ children: {
      score: lit({ children: { target: holder({ targetObjective: ifScore }) } }),
      data: lit({ children: {
        entity: lit({ children: { source: arg("minecraft:entity", { properties: entities, children: { path: arg("minecraft:nbt_path", tail) } }) } }),
        block: lit({ children: { sourcePos: arg("minecraft:block_pos", { children: { path: arg("minecraft:nbt_path", tail) } }) } }),
      } }),
      block: lit({ children: { pos: arg("minecraft:block_pos", { children: { block: arg("minecraft:block_predicate", tail) } }) } }),
    } }),
    store: lit({ children: { result: lit({ children: {
      block: lit({ children: { targetPos: arg("minecraft:block_pos", { children: { path: arg("minecraft:nbt_path", { children: {
        int: lit({ children: { scale: arg("brigadier:double", tail) } }) } }) } }) } }),
      bossbar: lit({ children: { id: arg("minecraft:resource_location", { children: { value: lit(tail), max: lit(tail) } }) } }),
    } }) } }),
    run: lit(),
  } }),
  return: lit({ children: { run: lit() } }),
} };
const parser = new CommandParser(tree, { textFormat: "json" });

const block = (pos: [number, number, number], command: string, extra: Partial<CommandBlockInfo> = {}): CommandBlockInfo =>
  ({ dimension: "minecraft:overworld", pos, kind: "impulse", facing: "east", conditional: false, auto: false, command, trackOutput: true, ...extra });
const decision = (blocks: CommandBlockInfo[], status: ChainDecision["status"], extra: Partial<ChainDecision> = {}): ChainDecision =>
  ({ head: { dimension: blocks[0]!.dimension, pos: blocks[0]!.pos }, blocks: blocks.map(b => b.pos), status, reason: "", ...extra });
const chain = (blocks: CommandBlockInfo[], status: ChainDecision["status"], extra: Partial<ChainDecision> = {}) => ({ blocks, decision: decision(blocks, status, extra) });

function detect(chains: ReturnType<typeof chain>[], comparators: Comparator[] = [], functions = new RuntimeState()) {
  const input: HazardInput = { blocks: chains.flatMap(c => c.blocks), chains, comparators, parser, functions };
  return detectChainHazards(input);
}

describe("ランタイムに回したチェーンの成否を読む箇所", () => {
  // 東向きのチェーン: (0,0,0) 先頭、(1,0,0) 後続
  const runtime = (deferred = false) => chain([block([0, 0, 0], "say a"), block([1, 0, 0], "say b", { kind: "chain" })], "runtime", deferred ? { deferred: true } : {});

  it("無効化した後続を読む比較器を検出する", () => {
    // facing は入力側を向く。西向きの比較器 (2,0,0) は (1,0,0) を読む
    expect(detect([runtime()], [{ dimension: "minecraft:overworld", pos: [2, 0, 0], facing: "west" }])).toMatchObject([
      { kind: "runtime_success_read", at: { pos: [2, 0, 0] }, related: [{ pos: [0, 0, 0] }] },
    ]);
  });

  it("後に回したチェーンの先頭を読む比較器を検出し、そうでない先頭や逆向きは検出しない", () => {
    const north: Comparator = { dimension: "minecraft:overworld", pos: [0, 0, 1], facing: "north" };
    expect(detect([runtime(true)], [north])).toMatchObject([{ kind: "runtime_success_read", at: { pos: [0, 0, 1] } }]);
    expect(detect([runtime()], [north])).toEqual([]);
    expect(detect([runtime()], [{ dimension: "minecraft:overworld", pos: [2, 0, 0], facing: "east" }])).toEqual([]);
    expect(detect([chain([block([0, 0, 0], "say a"), block([1, 0, 0], "say b", { kind: "chain" })], "native")], [{ dimension: "minecraft:overworld", pos: [2, 0, 0], facing: "west" }])).toEqual([]);
  });

  it("チェーンの外から後続の成否を読む条件付きブロックを検出する", () => {
    // (1,0,1) の北向きの条件付きブロックは、背後の (1,0,2) ではなく、南向きなら (1,0,0) を読む
    const reader = chain([block([1, 0, 1], "say c", { facing: "south", conditional: true })], "native");
    expect(detect([runtime(), reader])).toMatchObject([{ kind: "runtime_success_read", at: { pos: [1, 0, 1], command: "say c" } }]);
    const elsewhere = chain([block([1, 0, 1], "say c", { facing: "north", conditional: true })], "native");
    expect(detect([runtime(), elsewhere])).toEqual([]);
    // チェーンの中の条件付きブロックは振り分けで扱う
    expect(detect([chain([block([0, 0, 0], "say a"), block([1, 0, 0], "say b", { kind: "chain", conditional: true })], "runtime")])).toEqual([]);
  });
});

describe("ランタイムと BE のチェーンが同じ状態を読み書きする箇所", () => {
  it.each([
    ["native", false, "runtime", false, true],
    ["native", false, "runtime", true, true],
    ["runtime", false, "runtime", true, true],
    ["runtime", true, "runtime", false, true],
    ["runtime", false, "runtime", false, false],
    ["runtime", true, "runtime", true, false],
    ["native", false, "native", false, false],
  ] as const)("compares execution phases: %s deferred=%s vs %s deferred=%s (#625)", (a, aDeferred, b, bDeferred, warns) => {
    const hazards = detect([
      chain([block([0, 0, 0], "scoreboard players set #t s 1")], a, aDeferred ? {deferred: true} : {}),
      chain([block([0, 0, 5], "execute if score #t s matches 1 run say hi")], b, bDeferred ? {deferred: true} : {}),
    ]);
    expect(hazards).toHaveLength(warns ? 1 : 0);
    if (warns) expect(hazards[0]).toMatchObject({kind: "runtime_native_state", state: "score s"});
    const warnings = collectWarnings({
      scores: {objectives: 0, participants: 0, skipped: []}, storage: {entries: 0, errors: []},
      entities: {scheduled: 0, skipped: [], fields: []},
      datapacks: {functions: 0, omitted: [], nativeLines: {delegated: 0, undelegated: 0}, diagnostics: []},
      commands: {textFormat: "snbt", counts: {unchanged: 0, rewritten: 0, unsupported: 0, invalid: 0}, commandBlocks: [], chains: [], hazards},
    });
    expect(warnings.filter(w => w.code === "CHAIN_SHARED_STATE")).toHaveLength(warns ? 1 : 0);
  });

  it("ランタイムが書き、BE が読むスコアを検出する", () => {
    const hazards = detect([
      chain([block([0, 0, 0], "scoreboard players set #t s 1")], "runtime"),
      chain([block([0, 0, 5], "execute if score #t s matches 1 run say hi")], "native"),
    ]);
    expect(hazards).toMatchObject([{ kind: "runtime_native_state", state: "score s", at: { pos: [0, 0, 0] }, related: [{ pos: [0, 0, 5] }] }]);
  });

  it("関数の中の書き込みを、呼んだブロックと関数のパスで示す", () => {
    const functions = new RuntimeState();
    const source = "tag @s add ready";
    functions.functions.set("demo:mark", [toCommandIR(source, (parser.parse(source) as { ok: true; nodes: never }).nodes)]);
    const hazards = detect([
      chain([block([0, 0, 0], "function demo:mark")], "runtime"),
      chain([block([0, 0, 5], "execute as @e[tag=ready] run say hi")], "native"),
    ], [], functions);
    expect(hazards).toMatchObject([{ kind: "runtime_native_state", state: "tag ready", at: { pos: [0, 0, 0], function: "demo:mark", command: source } }]);
  });

  it("BE 側実装（Tier3）の関数は、どの状態とも重なる読み書きとして示す（#1173）", () => {
    const functions = new RuntimeState();
    // 作業コピーの関数は空になる（tier3-rewrites.ts）
    functions.functions.set("demo:impl", []);
    functions.bedrockFunctions.add("demo:impl");
    const impl = chain([block([0, 0, 0], "function demo:impl")], "runtime", { deferred: true });
    const hazards = detect([
      impl,
      chain([block([0, 0, 5], "execute if score #t s matches 1 run say hi")], "native"),
      chain([block([0, 0, 10], "execute as @e[tag=ready] run say hi")], "native"),
      // 状態を読み書きしないチェーンとは重ならない
      chain([block([0, 0, 15], "say plain")], "native"),
    ], [], functions);
    expect(hazards.map(h => [h.kind, h.state, h.at.function, [h.at, ...h.related ?? []].map(s => s.pos![2])])).toEqual([
      ["runtime_native_state", "score s", "demo:impl", [0, 5]],
      ["runtime_native_state", "tag ready", "demo:impl", [0, 10]],
    ]);
    // 同じフェーズのチェーンどうしは検出しない
    expect(detect([impl, chain([block([0, 0, 5], "scoreboard players set #t s 1")], "runtime", { deferred: true })], [], functions)).toEqual([]);
  });

  it("読むだけ、別の保持者、同じ側どうしは検出しない", () => {
    expect(detect([
      chain([block([0, 0, 0], "scoreboard players get #t s")], "runtime"),
      chain([block([0, 0, 5], "execute if score #t s matches 1 run say hi")], "native"),
    ])).toEqual([]);
    expect(detect([
      chain([block([0, 0, 0], "scoreboard players set #a s 1")], "runtime"),
      chain([block([0, 0, 5], "execute if score #b s matches 1 run say hi")], "native"),
    ])).toEqual([]);
    expect(detect([
      chain([block([0, 0, 0], "scoreboard players set #t s 1")], "native"),
      chain([block([0, 0, 5], "execute if score #t s matches 1 run say hi")], "native"),
    ])).toEqual([]);
  });
});

describe("bossbar・エンティティの Tags・ランタイムが扱うブロック NBT の共有（#1138）", () => {
  const pair = (write: string, read: string) => detect([
    chain([block([0, 0, 0], write)], "runtime", { deferred: true }),
    chain([block([0, 0, 5], read)], "native"),
  ]);

  it.each([
    ["bossbar set demo:b value 3", "execute as @a run bossbar get demo:b value", "bossbar demo:b"],
    ["execute store result bossbar demo:b max run say hi", "bossbar get demo:b value", "bossbar demo:b"],
    ['data modify entity @s Tags append value "ready"', "execute as @e[tag=ready] run say hi", "tag ready"],
    ['data modify entity @s Tags append value ["a","ready"]', "execute as @e[tag=ready] run say hi", "tag ready"],
    ["tag @s add ready", "execute as @e[nbt={Tags:[\"ready\"]}] run say hi", "tag ready"],
    ["tag @s add ready", "data get entity @s Tags", "tag ready"],
    ["tag @s add ready", "data get entity @s", "tag ready"],
    ["tag @s add ready", "execute if data entity @s Tags[0] run say hi", "tag ready"],
    ["tag @s add ready", "data modify storage demo:s v set from entity @s Tags", "tag ready"],
    ['data merge entity @s {Tags:["other"]}', "execute as @e[tag=ready] run say hi", "tag ready"],
    ["data remove entity @s Tags[0]", "execute as @e[tag=ready] run say hi", "tag ready"],
    ['data modify entity @s Tags set value ["x"]', "execute as @e[tag=ready] run say hi", "tag ready"],
    ["data modify entity @s Tags append from entity @p Tags[0]", "execute as @e[tag=ready] run say hi", "tag ready"],
    ['setblock 1 2 3 minecraft:chest{lock:{items:"minecraft:stick"}}', "execute if data block 1 2 3 lock run say hi", "items"],
    ['setblock 1 2 3 minecraft:chest{Items:[]}', 'execute if data entity @s {SelectedItem:{id:"minecraft:apple"}} run say hi', "items"],
    ['setblock 1 2 3 minecraft:structure_block{name:"demo:a",mode:"LOAD"}', "data get block 1 2 3 name", "items"],
    ["data merge block 1 2 3 {lock:{}}", 'execute if block 1 2 3 minecraft:chest{lock:{items:"minecraft:stick"}} run say hi', "items"],
  ])("%s と %s の共有を検出する", (write, read, state) => {
    expect(pair(write, read)).toMatchObject([{ kind: "runtime_native_state", state, at: { pos: [0, 0, 0] }, related: [{ pos: [0, 0, 5] }] }]);
  });

  it.each([
    ["bossbar set demo:b value 3", "bossbar get demo:other value"],
    ['data modify entity @s Tags append value "other"', "execute as @e[tag=ready] run say hi"],
    ["data merge entity @s {Invulnerable:1b}", "execute as @e[tag=ready] run say hi"],
    ["data remove entity @s CustomName", "execute as @e[tag=ready] run say hi"],
    ["tag @s add ready", "data get entity @s Pos"],
    ["setblock 1 2 3 minecraft:stone", "data get block 1 2 3"],
    ['setblock 1 2 3 minecraft:sign{is_waxed:1b}', "data get block 1 2 3"],
  ])("%s と %s は共有しない", (write, read) => {
    expect(pair(write, read)).toEqual([]);
  });

  it("名前を決められないタグどうしは tag * の 1 件だけにする", () => {
    expect(detect([
      chain([block([0, 0, 0], "data remove entity @s Tags[0]")], "runtime", { deferred: true }),
      chain([block([0, 0, 5], "data get entity @s Tags")], "native"),
      chain([block([0, 0, 9], "execute as @e[tag=ready] run say hi")], "native"),
    ])).toMatchObject([
      { state: "tag *", at: { pos: [0, 0, 0] }, related: [{ pos: [0, 0, 5] }] },
      { state: "tag ready", at: { pos: [0, 0, 0] }, related: [{ pos: [0, 0, 9] }] },
    ]);
  });

  it("別のチャンクのリピートどうしでも検出する", () => {
    const repeat = (pos: [number, number, number], command: string) => chain([block(pos, command, { kind: "repeat", auto: true })], "native");
    expect(detect([repeat([0, 0, 0], "bossbar set demo:b value 1"), repeat([16, 0, 0], "bossbar get demo:b value")]))
      .toMatchObject([{ kind: "repeat_chunk_state", state: "bossbar demo:b" }]);
    expect(detect([repeat([0, 0, 0], 'data merge entity @s {Tags:["a"]}'), repeat([16, 0, 0], "execute as @e[tag=b] run say hi")]))
      .toMatchObject([{ kind: "repeat_chunk_state", state: "tag b" }]);
  });
});

describe("チャンクをまたぐリピートチェーンが同じ状態を読み書きする箇所", () => {
  const repeat = (pos: [number, number, number], command: string) => chain([block(pos, command, { kind: "repeat", auto: true })], "native");

  it("別のチャンクのリピートどうしを検出する", () => {
    expect(detect([repeat([0, 0, 0], "data merge storage demo:s {a:1b}"), repeat([16, 0, 0], "data get storage demo:s")])).toMatchObject([
      { kind: "repeat_chunk_state", state: "storage demo:s", at: { pos: [0, 0, 0] }, related: [{ pos: [16, 0, 0] }] },
    ]);
  });

  it("同じチャンクの組は、Java の順の順位がなければ検出する（#1241）", () => {
    const pair = [repeat([0, 0, 0], "data merge storage demo:s {a:1b}"), repeat([15, 0, 15], "data get storage demo:s")];
    expect(detect(pair)).toMatchObject([{ kind: "repeat_block_state", state: "storage demo:s", at: { pos: [0, 0, 0] }, related: [{ pos: [15, 0, 15] }] }]);
    expect(detect(pair.map((entry, rank) => ({ ...entry, order: { input: "minecraft:overworld repeat 0,0", rank } })))).toEqual([]);
    expect(detect([pair[1]!, pair[1]!])).toEqual([]);
  });

  it("インパルス、読むだけのものは検出しない", () => {
    expect(detect([repeat([0, 0, 0], "data merge storage demo:s {a:1b}"), chain([block([16, 0, 0], "data get storage demo:s")], "native")])).toEqual([]);
    expect(detect([repeat([0, 0, 0], "data get storage demo:s"), repeat([16, 0, 0], "data get storage demo:s")])).toEqual([]);
    // Container NBT shares the state of item commands (#889).
    expect(detect([repeat([0, 0, 0], "data merge block 1 2 3 {Items:[]}"), repeat([16, 0, 0], "data merge block 1 2 3 {Items:[]}")])).toMatchObject([
      { kind: "repeat_chunk_state", state: "items" },
    ]);
  });
});

describe("コマンドブロックを書き換えるコマンド", () => {
  const one = (command: string, others: CommandBlockInfo[] = []) => detect([chain([block([0, 0, 0], command)], "native"), ...others.map(b => chain([b], "native"))])
    .filter(h => h.kind === "command_block_write");

  it("コマンドブロックの位置や項目を書き換えるものを検出する", () => {
    expect(one("data merge block ~ ~1 ~ {auto:1b}")).toMatchObject([{ at: { pos: [0, 0, 0], command: "data merge block ~ ~1 ~ {auto:1b}" } }]);
    expect(one("data merge block 5 0 0 {Text:1b}", [block([5, 0, 0], "say x")])).toMatchObject([{ reason: "コマンドブロックの NBT を書き換える" }]);
    expect(one("setblock ~ ~1 ~ minecraft:command_block")).toMatchObject([{ reason: expect.stringContaining("コマンドブロックを置く") }]);
    expect(one("setblock ~5 ~ ~ minecraft:air", [block([5, 0, 0], "say x")])).toHaveLength(1);
    expect(one("fill 4 0 0 6 0 0 minecraft:air", [block([5, 0, 0], "say x")])).toHaveLength(1);
  });

  it("関数の中のものはパスで示す", () => {
    const functions = new RuntimeState();
    const source = "data merge block 1 2 3 {Command:\"say hi\"}";
    functions.functions.set("demo:edit", [toCommandIR(source, (parser.parse(source) as { ok: true; nodes: never }).nodes)]);
    expect(detect([], [], functions)).toMatchObject([{ kind: "command_block_write", at: { function: "demo:edit", command: source } }]);
  });

  it("復元前の行でも、書き換える行を飛ばさない（#936）", () => {
    const sources = [
      "data merge block 1 2 3 {Command:\"say hi\"}", "data merge block 1 2 3 {auto:1b}", "data modify block 1 2 3 powered set value 1b",
      "setblock 1 2 3 minecraft:chain_command_block", "fill 1 2 3 4 5 6 minecraft:command_block",
      "execute store result block 1 2 3 SuccessCount int 1 run say hi", "return run setblock 1 2 3 minecraft:repeating_command_block",
    ];
    const encode = (source: string) => serializeCommandIR({ grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(source, (parser.parse(source) as { ok: true; nodes: never }).nodes) });
    const functions = new RuntimeState();
    functions.functions.setEncoded("demo:edit", ["say hi", "data merge block 1 2 3 {Text:1b}", ...sources].map(encode));
    expect(detect([], [], functions).map(h => h.at)).toEqual(sources.map(command => ({ function: "demo:edit", command })));
  });

  it("コマンドブロックでないブロックや、位置が決まらないものは検出しない", () => {
    expect(one("data merge block ~ ~1 ~ {Text:1b}")).toEqual([]);
    expect(one("setblock ~5 ~ ~ minecraft:air")).toEqual([]);
    expect(one("execute positioned 5 0 0 run setblock ~ ~ ~ minecraft:air", [block([5, 0, 0], "say x")])).toEqual([]);
    expect(one("fill 6 0 0 8 0 0 minecraft:air", [block([5, 0, 0], "say x")])).toEqual([]);
  });
});

it("detects tag reads hidden behind selector predicate references", () => {
  const functions = new RuntimeState();
  functions.predicates.definitions.set("demo:ref", readPredicate({condition: "minecraft:reference", name: "demo:tag"}));
  functions.predicates.definitions.set("demo:tag", readPredicate({condition: "minecraft:entity_properties", entity: "this", predicate: {nbt: '{Tags:["ready"]}'}}));
  expect(detect([
    chain([block([0, 0, 0], "execute as @e[predicate=demo:ref] run say hi")], "runtime"),
    chain([block([0, 0, 5], "tag @e add ready")], "native"),
  ], [], functions)).toMatchObject([{kind: "runtime_native_state", state: "tag ready"}]);
});

it("detects score and item reads hidden in predicates (#582)", () => {
  const functions = new RuntimeState();
  functions.predicates.definitions.set("demo:score", readPredicate({condition: "entity_scores", entity: "this", scores: {a: {min: {type: "score", target: {type: "fixed", name: "#low"}, score: "b"}}}}));
  functions.predicates.definitions.set("demo:gear", readPredicate({condition: "entity_properties", entity: "this", predicate: {equipment: {head: {}}}}));
  expect(functions.predicates.stateReads("demo:score")).toEqual([{state: "score a"}, {state: "score b", holder: "#low"}]);
  expect(functions.predicates.stateReads("demo:gear")).toEqual([{state: "items"}]);
  expect(detect([
    chain([block([0, 0, 0], "execute as @e[predicate=demo:score] run say hi")], "runtime"),
    chain([block([0, 0, 5], "scoreboard players set #low b 1")], "native"),
  ], [], functions)).toMatchObject([{kind: "runtime_native_state", state: "score b"}]);
});

it("detects score reads hidden in the conditions of a loot table and the tables it names (#894)", () => {
  const functions = new RuntimeState();
  const table = (entry: object) => readLootTable({pools: [{rolls: 1, entries: [entry]}]}).table!;
  functions.lootTables.set("demo:outer", table({type: "loot_table", value: "demo:inner"}));
  functions.lootTables.set("demo:inner", table({type: "item", name: "stone", condition: {type: "entity_scores", entity: "this", scores: {a: 1}}}));
  expect(detect([
    chain([block([0, 0, 0], "loot spawn 1 2 3 loot demo:outer")], "runtime"),
    chain([block([0, 0, 5], "scoreboard players set #x a 1")], "native"),
  ], [], functions)).toMatchObject([{kind: "runtime_native_state", state: "score a"}]);
});
