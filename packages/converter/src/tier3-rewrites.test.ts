// Adoption of rewrites that span functions, chains and removed definitions (#1068). The warnings come from the real analysis.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync, gzipSync } from "node:zlib";
import AdmZip from "adm-zip";
import { nbt, writeNbt, type CommandTreeNode } from "@je2be/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { collectWarnings } from "./convert-report.ts";
import { analyzeWorldConversion, type ConvertOptions } from "./convert.ts";
import { fixedJavaDataVersion, fixedJavaVersion } from "./java-grammars.ts";
import { stageTier3Rewrites } from "./tier3-rewrites.ts";

const installed = vi.hoisted(() => ({ grammars: [] as unknown[] }));
vi.mock("./java-grammars.ts", async (original) => ({ ...await original<typeof import("./java-grammars.ts")>(), loadJavaGrammars: () => installed.grammars }));
vi.mock("./vanilla-recipes.ts", () => ({ loadVanillaRecipes: () => ({ recipes: new Map(), itemTags: new Map() }) }));
vi.mock("./entity-type-tags.ts", async (original) => ({ ...await original<typeof import("./entity-type-tags.ts")>(), collectEntityTypeTags: () => undefined }));

const word = (next: Partial<CommandTreeNode>): CommandTreeNode => ({ type: "argument", parser: "minecraft:objective", ...next });
const literal = (children: Record<string, CommandTreeNode>): CommandTreeNode => ({ type: "literal", children });
const tree: CommandTreeNode = { type: "root", children: {
  team: literal({ add: literal({ team: { type: "argument", parser: "minecraft:team", executable: true } }) }),
  scoreboard: literal({ players: literal({ set: literal({ targets: { type: "argument", parser: "minecraft:score_holder", children: {
    objective: word({ children: { score: { type: "argument", parser: "brigadier:integer", executable: true } } }),
  } } }) }) }),
} };

const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const jsonHash = (value: unknown) => hash(JSON.stringify(value));
const set = (name: string) => `scoreboard players set ${name} t 1`;
const unsupported = "team add fixture";
const overworld = "minecraft:overworld";
const recipe = JSON.stringify({ type: "minecraft:crafting_shapeless", ingredients: ["minecraft:stick"],
  result: { id: "minecraft:stick", components: { "minecraft:custom_data": { fixture: 1 } } } });
const recipePath = "data/demo/recipe/key.json";
const functionPath = (name: string) => `data/demo/function/${name}.mcfunction`;

let dir: string, world: string, rewrites: string, options: ConvertOptions;
const write = (file: string, body: string | Buffer) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, body); };
type Packs = Record<string, Record<string, string>>;

/** Enabled packs in order (a name ending in .zip is zipped), and one chain of two blocks from (0, 0, 0) to the south. */
function makeWorld(packs: Packs, commands: [string, string] = [set("a"), set("b")]): void {
  rmSync(world, { recursive: true, force: true });
  const strings = (values: string[]) => nbt.list("string", values.map(nbt.string));
  write(join(world, "level.dat"), gzipSync(writeNbt({ name: "", tag: nbt.compound({ Data: nbt.compound({
    DataVersion: nbt.int(fixedJavaDataVersion),
    DataPacks: nbt.compound({ Enabled: strings(Object.keys(packs).map(name => `file/${name}`)), Disabled: strings([]) }),
  }) }) }, "java")));
  for (const [name, files] of Object.entries(packs)) {
    const all = { "pack.mcmeta": JSON.stringify({ pack: { pack_format: 101 } }), ...files };
    if (name.endsWith(".zip")) {
      const zip = new AdmZip();
      for (const [path, body] of Object.entries(all)) zip.addFile(path, Buffer.from(body));
      mkdirSync(join(world, "datapacks"), { recursive: true });
      zip.writeZip(join(world, "datapacks", name));
    } else for (const [path, body] of Object.entries(all)) write(join(world, "datapacks", name, path), body);
  }
  const states = new BigInt64Array(256);
  states[0] = 1n; // z 0
  states[1] = 2n; // z 1
  const block = (name: string) => nbt.compound({ Name: nbt.string(name), Properties: nbt.compound({ facing: nbt.string("south"), conditional: nbt.string("false") }) });
  const body = deflateSync(writeNbt({ name: "", tag: nbt.compound({
    sections: nbt.list("compound", [nbt.compound({ Y: nbt.byte(0), block_states: nbt.compound({
      palette: nbt.list("compound", [nbt.compound({ Name: nbt.string("minecraft:air") }), block("minecraft:command_block"), block("minecraft:chain_command_block")]),
      data: { type: "longArray", value: states },
    }) })]),
    block_entities: nbt.list("compound", commands.map((command, z) => nbt.compound({ id: nbt.string("minecraft:command_block"),
      x: nbt.int(0), y: nbt.int(0), z: nbt.int(z), Command: nbt.string(command), auto: nbt.byte(z) }))),
  }) }, "java"));
  const region = Buffer.alloc(3 * 4096);
  region.writeUInt32BE((2 << 8) | 1, 0);
  region.writeUInt32BE(body.length + 1, 8192);
  region[8196] = 2;
  region.set(body, 8197);
  write(join(world, "region", "r.0.0.mca"), region);
}

type Part = { target: Record<string, unknown>; body: Record<string, unknown>; digest: string };
function functions(pack: string, bodies: Record<string, [original: string | null, replacement: string]>): Part {
  const ids = Object.keys(bodies).map(name => `demo:${name}`);
  const files = Object.entries(bodies).map(([name, [original, replacement]]) => {
    const path = `packs/${pack}/${functionPath(name)}`;
    write(join(rewrites, path), replacement);
    return { path, originalSha256: original === null ? null : hash(original), sha256: hash(replacement) };
  });
  return { target: { kind: "function", pack, functions: ids }, body: { files },
    digest: jsonHash(["function", pack, ids, files.map(f => [f.path, f.originalSha256, f.sha256])]) };
}
function chain(original: [string, string], commands: [string, string]): Part {
  const head = [0, 0, 0];
  const originalSha256 = jsonHash(original.map((command, z) => [overworld, [0, 0, z], z ? "chain" : "impulse", "south", false, z === 1, command]));
  const sha256 = jsonHash(commands);
  return { target: { kind: "chain", dimension: overworld, head }, body: { commands, originalSha256, sha256 },
    digest: jsonHash(["chain", overworld, head, originalSha256, sha256]) };
}
function removal(pack: string, definitions: Record<string, string>): Part {
  const files = Object.entries(definitions).map(([path, body]) => ({ path: `packs/${pack}/${path}`, originalSha256: hash(body), sha256: null }));
  return { target: { kind: "definition", pack, paths: Object.keys(definitions) }, body: { files },
    digest: jsonHash(["definition", pack, files.map(f => [f.path, f.originalSha256, null])]) };
}
const actions = (source = world) => collectWarnings(analyzeWorldConversion(source, options)).filter(w => w.severity === "action");
const item = (target: unknown, body: object, digest: string, warnings = actions().map(({ code, where }) => ({ code, where }))) => ({
  id: "item", status: "adopted", differences: [], target, warnings, ...body,
  verification: { scenario: "fixture", failedBefore: true, java: "passed", bedrock: "passed", runs: 3, converter: "fixture", sha256: digest },
});
const single = ({ target, body, digest }: Part) => item(target, body, digest);
const composite = (...parts: Part[]) => item({ kind: "composite", targets: parts.map(part => part.target) }, { parts: parts.map(part => part.body) },
  jsonHash(["composite", parts.map(part => part.digest)]));
function stage(...items: unknown[]) {
  write(join(rewrites, "rewrites.json"), JSON.stringify({ schemaVersion: 1, rewrites: items }));
  const work = mkdtempSync(join(dir, "work-"));
  return stageTier3Rewrites(world, work, rewrites, options);
}
function expectRejected(entry: unknown, reason: string): void {
  const { source, rewrites: [result] } = stage(entry);
  expect(result).toMatchObject({ status: "unsupported", reason: expect.stringContaining(reason) });
  expect(source).toBe(world);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "je2be-tier3-"));
  // convert.test.ts compares the conversion directories in the shared temporary directory while this file runs.
  for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, dir);
  world = join(dir, "world");
  rewrites = join(dir, "rewrites");
  const commandsJson = join(dir, "commands.json"), blocksJson = join(dir, "blocks.json"), mappingsJson = join(dir, "mappings.json");
  write(commandsJson, JSON.stringify(tree));
  write(blocksJson, "{}");
  write(mappingsJson, JSON.stringify({ schemaVersion: 1, source: { repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {} }, blocks: [],
    items: [{ javaId: "minecraft:stick", bedrockId: "minecraft:stick" }] }));
  for (const name of ["LICENSE.geyser.txt", "NOTICE.txt"]) write(join(dir, name), "");
  installed.grammars = [{ version: fixedJavaVersion, dataVersion: fixedJavaDataVersion, packFormat: 101, packMinor: 0, textFormat: "snbt", commandsPath: commandsJson,
    java: "", serverDirectory: "", commandsSha256: hash(readFileSync(commandsJson)), source: { version: fixedJavaVersion, url: "https://example.invalid/", sha1: "0".repeat(40), functionDirectory: "function" } }];
  options = { java: "", chunkerJar: "", rewrite: { commandsJson, blocksJson, mappingsJson } };
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

it("still adopts a single function and a single chain with their own hashes", () => {
  const chainCommands: [string, string] = [unsupported, set("b")];
  makeWorld({ pack: { [functionPath("main")]: unsupported } }, chainCommands);
  const all = actions();
  const refs = (match: (where: string) => boolean) => all.filter(w => match(w.where)).map(({ code, where }) => ({ code, where }));
  const first = { ...single(functions("pack", { main: [unsupported, set("a")] })), id: "function", warnings: refs(where => where.startsWith("pack ")) };
  const second = { ...single(chain(chainCommands, [set("a"), set("b")])), id: "chain", warnings: refs(where => where.startsWith(overworld)) };
  const { source, rewrites: results } = stage(first, second);
  expect(results.map(({ status, reason }) => [status, reason])).toEqual([["adopted", expect.any(String)], ["adopted", expect.any(String)]]);
  expect(actions(source)).toEqual([]);
});

it.each(["pack", "pack.zip"])("adopts a function that replaces a removed recipe in %s", name => {
  makeWorld({ [name]: { [recipePath]: recipe, [functionPath("main")]: set("a") } });
  expect(actions().map(({ code, where }) => [code, where])).toEqual([["DP_RECIPE_UNSUPPORTED", `${name} ${recipePath}`]]);
  const exchange = functions(name, { main: [set("a"), set("b")], exchange: [null, set("c")] });
  const { source, rewrites: [result] } = stage(composite(removal(name, { [recipePath]: recipe }), exchange));
  expect(result).toMatchObject({ status: "adopted", target: { kind: "composite" } });
  expect(actions(source)).toEqual([]);
  expect(analyzeWorldConversion(source, options).datapacks.functions).toBe(2);
  // The input keeps the recipe.
  expect(actions()).toHaveLength(1);
  if (name === "pack") expect([world, source].map(path => existsSync(join(path, "datapacks", name, recipePath)))).toEqual([true, false]);
});

it("adopts a chain together with a reader and a helper that had no warning", () => {
  const original: [string, string] = [unsupported, set("b")];
  makeWorld({ pack: { [functionPath("reader")]: set("a") } }, original);
  const parts = [chain(original, [set("c"), set("b")]), functions("pack", { reader: [set("a"), set("c")], helper: [null, set("d")] })];
  const { source, rewrites: [result] } = stage(composite(...parts));
  expect(result).toMatchObject({ status: "adopted" });
  expect(actions(source)).toEqual([]);
  expect(readFileSync(join(source, "datapacks/pack", functionPath("reader")), "utf8")).toBe(set("c"));
  // Split into two items, the part without a warning cannot be adopted.
  expectRejected(single(parts[1]!), "対象の要対応の警告が元の変換にありません");
});

it("rejects a composite whole when a hash, the warnings or the targets do not match", () => {
  const original: [string, string] = [unsupported, set("b")];
  const other = "data/demo/recipe/other.json";
  makeWorld({ pack: { [recipePath]: recipe, [other]: recipe, [functionPath("main")]: set("a") } }, original);
  const fixedChain = chain(original, [set("a"), set("b")]);
  const both = { [recipePath]: recipe, [other]: recipe };
  const good = () => functions("pack", { main: [set("a"), set("c")] });

  expectRejected(composite(fixedChain, good(), removal("pack", { [recipePath]: recipe + " " })), "元のハッシュが一致しません");
  expectRejected(composite(chain([set("x"), set("b")], [set("a"), set("b")]), good()), "元のチェーンのハッシュ");
  // The proof covers every part.
  const unproven = composite(fixedChain, good(), removal("pack", both));
  unproven.verification.sha256 = composite(fixedChain, good()).verification.sha256;
  expectRejected(unproven, "検証の記録と書き直しのハッシュが一致しません");
  // A definition must be the site of a warning the item resolves.
  const unlisted = composite(fixedChain, good(), removal("pack", both));
  unlisted.warnings = unlisted.warnings.filter(({ where }) => !where.includes("other"));
  expectRejected(unlisted, "無効化する定義ごとに");
  // The warning of `other` is outside this item.
  expectRejected(composite(good(), removal("pack", { [recipePath]: recipe })), "対象の要対応の警告が元の変換にありません");
  // Warnings left in a target, and new ones in a helper.
  expectRejected(composite(chain(original, [unsupported, set("a")]), removal("pack", both)), "新しい、または対象に残った要対応");
  expectRejected(composite(fixedChain, removal("pack", both), functions("pack", { helper: [null, unsupported] })), "新しい、または対象に残った要対応");
  expectRejected(composite(fixedChain, fixedChain, removal("pack", both)), "対象が重なります");
  expectRejected(composite(fixedChain, good(), good()), "対象が重なります");
  // Removing definitions without a replacement only hides the warning.
  expectRejected(composite(removal("pack", both)), "ID、対象");
  expectRejected(single(removal("pack", both)), "ID、対象");

  const { rewrites: results } = stage({ ...composite(fixedChain, good(), removal("pack", both)), id: "all" }, { ...composite(fixedChain, good()), id: "again" });
  expect(results).toMatchObject([{ status: "adopted" }, { status: "unsupported", reason: expect.any(String) }]);
});

it("rejects the removal of a definition another layer, pack or the game also has", () => {
  const main = { [functionPath("main")]: set("a") };
  const entry = (path = recipePath) => composite(functions("pack", { main: [set("a"), set("b")] }), removal("pack", { [path]: recipe }));
  makeWorld({ pack: { ...main, [recipePath]: recipe, [`old/${recipePath}`]: recipe } });
  expectRejected(entry(), "オーバーレイに同じ定義");
  makeWorld({ below: { [recipePath]: recipe }, pack: { ...main, [recipePath]: recipe } });
  expectRejected(entry(), "別の有効なデータパックに同じ定義");
  makeWorld({ pack: { ...main, [recipePath]: recipe }, above: { [recipePath]: recipe } });
  expectRejected(entry(), "別の有効なデータパックに同じ定義");
  const vanilla = "data/minecraft/recipe/stick.json";
  makeWorld({ pack: { ...main, [vanilla]: recipe } });
  expectRejected(entry(vanilla), "minecraft 名前空間");
  const legacy = "data/demo/recipes/key.json";
  makeWorld({ pack: { ...main, [legacy]: recipe } });
  expectRejected(entry(legacy), "この Java 版が読まない");
  makeWorld({ pack: main });
  expectRejected(entry("data/demo/tags/item/key.json"), "ID、対象");
});
