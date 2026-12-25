// 明示した --commands / --blocks と版別資材の選択が、コマンドブロックとデータパックで揃うことを確かめる（#843）。
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync, gzipSync } from "node:zlib";
import { deserializeCommandIR, MappingLookup, nbt, writeNbt, type CommandTreeNode } from "@je2be/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { blockReadNeeds } from "./block-reads.ts";
import { prepareWorldCommands, type RewriteResources } from "./command-rewrite.ts";
import { collectDatapacks } from "./datapacks.ts";
import { fixedJavaDataVersion, fixedJavaVersion, loadJavaGrammars, type JavaGrammarInstallation } from "./java-grammars.ts";
import { blocksJsonFor, installedBlocksJson, overriddenGrammarVersion } from "./world-grammar.ts";

vi.mock("./java-grammars.ts", async (original) => ({ ...await original<typeof import("./java-grammars.ts")>(), loadJavaGrammars: vi.fn(() => []) }));
vi.mock("./entity-type-tags.ts", async (original) => ({ ...await original<typeof import("./entity-type-tags.ts")>(), collectEntityTypeTags: () => undefined }));

const OLD = 4671; // 1.21.11
const UNKNOWN = 4670; // 文法を用意していない版
const literal = (name: string): CommandTreeNode => ({ type: "root", children: { [name]: { type: "literal", children: { message: { type: "argument", parser: "minecraft:message", executable: true } } } } });
const setblock: CommandTreeNode = { type: "root", children: { setblock: { type: "literal", children: { pos: { type: "argument", parser: "minecraft:block_pos", children: { block: { type: "argument", parser: "minecraft:block_state", executable: true } } } } } } };
const signBlocks = (rotation: string) => ({ "minecraft:oak_sign": { states: [{ default: true, properties: { rotation, waterlogged: "false" } }] } });
const sign = (rotation: string) => ({ java: { id: "minecraft:oak_sign", states: { rotation, waterlogged: "false" } }, bedrock: { id: "minecraft:standing_sign", states: { ground_sign_direction: Number(rotation) } } });
const mappings = new MappingLookup({ schemaVersion: 1, source: { repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {} }, blocks: [sign("0"), sign("8")], items: [] });

let dir: string;
let res: RewriteResources;
const json = (name: string, value: unknown) => { const file = join(dir, name); writeFileSync(file, JSON.stringify(value)); return file; };

/** 生成済みの旧版の文法。commands.json と同じ場所に blocks.json を持つ。 */
function install(tree: CommandTreeNode, dataVersion = OLD, version = "1.21.11"): JavaGrammarInstallation {
  const reports = join(dir, "grammars", version);
  mkdirSync(reports, { recursive: true });
  const commandsPath = join(reports, "commands.json");
  writeFileSync(commandsPath, JSON.stringify(tree));
  writeFileSync(join(reports, "blocks.json"), JSON.stringify(signBlocks("0")));
  return {
    version, dataVersion, packFormat: 94, packMinor: 1, textFormat: "snbt", commandsPath, java: "", serverDirectory: "",
    commandsSha256: createHash("sha256").update(readFileSync(commandsPath)).digest("hex"),
    source: { version, url: "https://example.invalid/", sha1: "0".repeat(40), functionDirectory: "function" },
  };
}

/** コマンドブロック1個と、関数1個のパックを持つワールド */
function makeWorld(dataVersion: number | undefined, command: string, line = command): string {
  const world = join(dir, "world");
  mkdirSync(join(world, "region"), { recursive: true });
  const strings = (values: string[]) => nbt.list("string", values.map(nbt.string));
  writeFileSync(join(world, "level.dat"), gzipSync(writeNbt({ name: "", tag: nbt.compound({ Data: nbt.compound({
    ...(dataVersion === undefined ? {} : { DataVersion: nbt.int(dataVersion) }),
    DataPacks: nbt.compound({ Enabled: strings(["file/one"]), Disabled: strings([]) }),
  }) }) }, "java")));
  const pack = join(world, "datapacks", "one");
  mkdirSync(join(pack, "data", "demo", "function"), { recursive: true });
  writeFileSync(join(pack, "pack.mcmeta"), JSON.stringify({ pack: { pack_format: 94 } }));
  writeFileSync(join(pack, "data", "demo", "function", "a.mcfunction"), `${line}\n`);
  const body = deflateSync(writeNbt({ name: "", tag: nbt.compound({
    xPos: nbt.int(0), zPos: nbt.int(0), sections: nbt.list("compound", []),
    block_entities: nbt.list("compound", [nbt.compound({ id: nbt.string("minecraft:command_block"), x: nbt.int(0), y: nbt.int(0), z: nbt.int(0), Command: nbt.string(command) })]),
  }) }, "java"));
  const region = Buffer.alloc(3 * 4096);
  region.writeUInt32BE((2 << 8) | 1, 0);
  region.writeUInt32BE(body.length + 1, 8192);
  region[8196] = 2;
  region.set(body, 8197);
  writeFileSync(join(world, "region", "r.0.0.mca"), region);
  return world;
}

const packs = (world: string) => collectDatapacks(world, { mappings, blocksJson: res.blocksJson, ...(res.overrides && { overrides: res.overrides }) });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "je2be-world-grammar-"));
  res = { commandsJson: json("fixed-commands.json", literal("fixedonly")), blocksJson: json("fixed-blocks.json", signBlocks("8")), mappingsJson: "" };
});
afterEach(() => { vi.mocked(loadJavaGrammars).mockReturnValue([]); rmSync(dir, { recursive: true, force: true }); });

it.each([
  ["旧版", OLD, "1.21.11"], ["固定版", fixedJavaDataVersion, fixedJavaVersion], ["DataVersion なし", undefined, fixedJavaVersion],
])("%s のワールドで、明示した --commands をコマンドブロックとデータパックの両方に使う", (_, dataVersion, version) => {
  vi.mocked(loadJavaGrammars).mockReturnValue([install(literal("installedonly"))]);
  const world = makeWorld(dataVersion, "explicitonly hello");
  const before = prepareWorldCommands(world, res, mappings).report.counts;
  expect(before.invalid + before.unsupported).toBe(1);
  expect(packs(world).packs[0]!.functions).toEqual({});

  res.overrides = { commandsJson: json("explicit.json", literal("explicitonly")) };
  expect(prepareWorldCommands(world, res, mappings).report.counts.invalid).toBe(0);
  // 文法が読めたことは、文法にない命令が invalid（文法なしの unsupported ではない）になることでも確かめる。
  expect(prepareWorldCommands(makeWorld(dataVersion, "installedonly hello"), res, mappings).report.counts.invalid).toBe(1);
  const result = packs(makeWorld(dataVersion, "explicitonly hello"));
  expect(result.packs[0]).toMatchObject({ grammar: version });
  expect(deserializeCommandIR(result.packs[0]!.functions["demo:a"]![0]!)).toMatchObject({ ok: true, document: { grammarVersion: version } });
});

it("明示した commands.json の版は、ワールドの版、ハッシュの一致、固定版の順に決め、ほかは推測しない", () => {
  const old = install(literal("old"));
  const other = json("other.json", literal("other"));
  expect(overriddenGrammarVersion([old], OLD, other)).toBe(old);
  expect(overriddenGrammarVersion([old], undefined, old.commandsPath)).toBe(old);
  expect(overriddenGrammarVersion([old], 4189, old.commandsPath)).toMatchObject({ version: "1.21.11", textFormat: "json" });
  expect(overriddenGrammarVersion([old], undefined, other)).toMatchObject({ version: fixedJavaVersion });
  expect(overriddenGrammarVersion([old], UNKNOWN, other)).toBeUndefined();
});

it("旧版のマクロのブロックは対象版の既定状態を使い、明示した --blocks はそれより優先する", () => {
  vi.mocked(loadJavaGrammars).mockReturnValue([install(setblock), install(setblock, fixedJavaDataVersion, fixedJavaVersion)]);
  const line = "$setblock $(x) $(y) $(z) oak_sign";
  const rotation = (world: string) => packs(world).macroBlocks?.defaults["minecraft:oak_sign"]?.rotation;
  expect(rotation(makeWorld(OLD, "", line))).toBe("0");
  expect(rotation(makeWorld(fixedJavaDataVersion, "", line))).toBe("8");
  res.overrides = { blocksJson: json("explicit-blocks.json", signBlocks("4")) };
  expect(rotation(makeWorld(OLD, "", line))).toBe("4");
  expect(rotation(makeWorld(fixedJavaDataVersion, "", line))).toBe("4");
});

it.each([["旧版", OLD], ["固定版", fixedJavaDataVersion]])("%s のコマンドブロックの書き換えも、明示した --blocks の既定状態を使う", (_, dataVersion) => {
  vi.mocked(loadJavaGrammars).mockReturnValue([install(setblock)]);
  res.commandsJson = json("setblock.json", setblock);
  const command = "setblock 0 0 0 oak_sign";
  const bedrock = () => prepareWorldCommands(makeWorld(dataVersion, command), res, mappings).report.commandBlocks[0]?.bedrock;
  expect(bedrock()).toContain(`"ground_sign_direction"=${dataVersion === OLD ? 0 : 8}`);
  res.overrides = { blocksJson: json("explicit-blocks.json", signBlocks(dataVersion === OLD ? "8" : "0")) };
  expect(bedrock()).toContain(`"ground_sign_direction"=${dataVersion === OLD ? 8 : 0}`);
});

it("blocks.json は明示指定、固定版のレポート、版別の文法の隣の順に選ぶ", () => {
  const old = install(literal("old"));
  expect(blocksJsonFor(old, "fixed", { blocksJson: "explicit" })).toBe("explicit");
  expect(blocksJsonFor(old, "fixed")).toBe(join(dir, "grammars", "1.21.11", "blocks.json"));
  expect(blocksJsonFor({ ...old, dataVersion: fixedJavaDataVersion }, "fixed")).toBe("fixed");
});

it("extract は対象版の blocks.json を使い、なければ固定版で代用したことを示す", () => {
  const old = install(literal("old"));
  vi.mocked(loadJavaGrammars).mockReturnValue([old]);
  expect(installedBlocksJson(UNKNOWN, dir)).toBeUndefined();
  const reports = join(dir, `reports-${fixedJavaVersion}`, "reports");
  mkdirSync(reports, { recursive: true });
  writeFileSync(join(reports, "blocks.json"), "{}");
  expect(installedBlocksJson(OLD, dir)).toEqual({ path: join(dir, "grammars", "1.21.11", "blocks.json"), exact: true });
  expect(installedBlocksJson(fixedJavaDataVersion, dir)).toEqual({ path: join(reports, "blocks.json"), exact: true });
  for (const version of [UNKNOWN, undefined]) expect(installedBlocksJson(version, dir)).toEqual({ path: join(reports, "blocks.json"), exact: false });
});

it("region/ の ._r.0.0.mca を読み書きせず、正規のリージョンだけを書き換える", () => {
  res.commandsJson = json("setblock.json", setblock);
  const world = makeWorld(fixedJavaDataVersion, "setblock 0 0 0 oak_sign");
  const junk = Buffer.alloc(9000, 0x05); // AppleDouble を模した、リージョンとして読めない内容
  writeFileSync(join(world, "region", "._r.0.0.mca"), junk);
  const before = readFileSync(join(world, "region", "r.0.0.mca"));
  expect(prepareWorldCommands(world, res, mappings).report.counts.rewritten).toBe(1);
  expect(readFileSync(join(world, "region", "._r.0.0.mca"))).toEqual(junk);
  expect(readFileSync(join(world, "region", "r.0.0.mca"))).not.toEqual(before);
});

it("改名前の chain の省いた状態を、旧版の既定値で補う（#1499）", () => {
  const states = ["x", "y", "z"].map(axis => ({ axis, waterlogged: "false" }));
  const chain = new MappingLookup({ schemaVersion: 1, source: { repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {} }, items: [],
    blocks: states.map(s => ({ java: { id: "minecraft:iron_chain", states: s }, bedrock: { id: "minecraft:iron_chain", states: { pillar_axis: s.axis } } })) });
  const place = setblock.children!.setblock!;
  const condition: CommandTreeNode = { type: "literal", children: { block: { type: "literal", children: { pos: { type: "argument", parser: "minecraft:block_pos", children: { block: { type: "argument", parser: "minecraft:block_predicate", redirect: ["execute"] } } } } } } };
  const old = install({ type: "root", children: { setblock: place, execute: { type: "literal", children: { if: condition, run: { type: "literal" } } } } }, 3700, "1.20.4");
  old.source.functionDirectory = "functions";
  writeFileSync(join(dir, "grammars", "1.20.4", "blocks.json"), JSON.stringify({ "minecraft:chain": { states: states.map(s => ({ properties: s, ...(s.axis === "y" && { default: true }) })) } }));
  vi.mocked(loadJavaGrammars).mockReturnValue([old]);
  const convert = (line: string) => {
    const world = makeWorld(3700, line.replace("$", "").replace("$(x)", "0"), line);
    renameSync(join(world, "datapacks", "one", "data", "demo", "function"), join(world, "datapacks", "one", "data", "demo", "functions"));
    const packs = collectDatapacks(world, { mappings: chain, blocksJson: res.blocksJson });
    const { bedrock } = prepareWorldCommands(world, res, chain).report.commandBlocks[0]!;
    rmSync(world, { recursive: true });
    return { bedrock, packs };
  };
  for (const [block, axis] of [["chain", "y"], ["minecraft:chain[axis=x]", "x"]]) {
    const { bedrock, packs } = convert(`setblock 0 0 0 ${block}`);
    expect(bedrock).toBe(`setblock 0 0 0 minecraft:iron_chain ["pillar_axis"="${axis}"]`);
    expect(packs.report.diagnostics).toEqual([]);
    expect(packs.nativeCommands.map(([, command]) => command)).toEqual([bedrock]);
  }
  const { packs } = convert("$setblock $(x) 0 0 chain");
  expect(packs.report.diagnostics).toEqual([]);
  expect(packs.macroBlocks?.defaults["minecraft:iron_chain"]).toEqual({ axis: "y", waterlogged: "false" });
  const lines = (line: string) => Object.values(convert(line).packs.packs[0]!.functions).flat();
  expect(blockReadNeeds(lines("$execute if block $(x) 0 0 chain run setblock 0 0 0 chain"))).toEqual(new Set(["minecraft:iron_chain"]));
});
