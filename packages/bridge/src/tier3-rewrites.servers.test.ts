import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { INIT_LOG_MARK, JavaWorld, javaGrammarSources, setupJavaGrammar, type ConvertReport, type ReportWarning } from "@je2be/converter";
import { BedrockServer } from "./bedrock.ts";
import { paths, repoRoot } from "./paths.ts";
import { waitBedrockTicks } from "./poc-kit.ts";
import { loadScenarioDatapack, startScenarioJava } from "./scenario/datapack.ts";
import { javaAction, javaTicks, observeBedrock, observeJava } from "./scenario/run.ts";
import type { ScenarioCommandBlock } from "./scenario/types.ts";

const hash = (body: string | Buffer) => createHash("sha256").update(body).digest("hex");
const jsonHash = (body: unknown) => hash(JSON.stringify(body));
const read = (file: string) => readFileSync(file, "utf8");
function write(file: string, body: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
}
function convertCli(source: string, out: string, bundle?: string) {
  const cli = join(repoRoot, "packages/converter/src/cli.ts");
  execFileSync(process.execPath, [cli, "convert", source, "--out", out, ...(bundle ? ["--rewrites", bundle] : [])], { stdio: "pipe", timeout: 180_000 });
  return { out, report: JSON.parse(read(out + ".report.json")) as ConvertReport & { warnings: ReportWarning[] }, markdown: read(out + ".report.md") };
}

it("adopts a verified function, chain and Bedrock implementation through the CLI and plays them in BDS", async () => {
  await setupJavaGrammar(javaGrammarSources().find(source => source.version === "26.3")!);
  const work = mkdtempSync(join(paths.servers, "tier3-rewrites-"));
  const source = join(work, "source");
  const rewrites = join(work, "rewrites");
  const run = (name: string, bundle?: string) => convertCli(source, join(work, name), bundle);
  const originalFunction = "execute store success score fixture_function t run team add tierfn";
  const originalBedrock = "execute store success score fixture_bedrock t run team add tierbedrock";
  const pack = { functions: { "demo:main": [originalFunction], "demo:bedrock": [originalBedrock] } };
  const blocks: ScenarioCommandBlock[] = [
    { pos: [2, -57, 2], kind: "impulse", facing: "south", alwaysActive: false, command: "team add tierchain" },
    { pos: [2, -57, 3], kind: "chain", facing: "south", alwaysActive: true, conditional: true, command: "scoreboard players set fixture_chain t 1" },
    { pos: [8, -57, 2], kind: "impulse", facing: "south", alwaysActive: false, command: "function demo:main" },
    { pos: [12, -57, 2], kind: "impulse", facing: "south", alwaysActive: false, command: "function demo:bedrock" },
  ];
  const triggers = [2, 8, 12].map(x => `setblock ${x} -57 1 minecraft:redstone_block`);
  const observe = { scores: ["t"] };
  const replacementFunction = "function demo:helper\n";
  const replacementHelper = "scoreboard players set fixture_function t 1\n";
  const replacementChain = ["scoreboard players set fixture_chain t 0", blocks[1]!.command];
  try {
    const java = await startScenarioJava(pack);
    let expected;
    try {
      await loadScenarioDatapack(java, pack, []);
      await java.exec("tick freeze");
      await java.exec("scoreboard objectives add t dummy");
      for (const name of ["fixture_function", "fixture_chain", "fixture_bedrock"]) await java.exec(`scoreboard players set ${name} t 0`);
      await javaAction(java, { commandBlocks: blocks }, []);
      await java.dump({});
      cpSync(java.worldDirectory, source, { recursive: true });
      for (const command of triggers) await javaAction(java, { run: command }, []);
      await javaTicks(java, 10);
      expected = (await observeJava(java, observe, [])).scores;
      expect(expected).toEqual({ t: { fixture_chain: 1, fixture_function: 1, fixture_bedrock: 1 } });
      const rewrittenPack = { functions: { "demo:main": [replacementFunction.trim()], "demo:helper": [replacementHelper.trim()], "demo:bedrock": ["scoreboard players set fixture_bedrock t 1"] } };
      await loadScenarioDatapack(java, rewrittenPack, []);
      for (const x of [2, 8, 12]) await javaAction(java, { run: `setblock ${x} -57 1 minecraft:air` }, []);
      await javaTicks(java, 4);
      for (const name of ["fixture_function", "fixture_chain", "fixture_bedrock"]) await java.exec(`scoreboard players set ${name} t 0`);
      await java.exec(`data merge block ${blocks[0]!.pos.join(" ")} {Command:${JSON.stringify(replacementChain[0])}}`);
      for (const command of triggers) await javaAction(java, { run: command }, []);
      await javaTicks(java, 10);
      expect((await observeJava(java, observe, [])).scores).toEqual(expected);
    } finally { await java.stop(); }

    const baseline = run("baseline");
    expect(baseline.report).not.toHaveProperty("rewrites");
    const actions = baseline.report.warnings.filter(w => w.severity === "action");
    const refs = (filter: (warning: ReportWarning) => boolean) => actions.filter(filter).map(({ code, where }) => ({ code, where }));
    const packName = "je2be-scenario";
    const mainPath = "data/demo/function/main.mcfunction";
    const helperPath = "data/demo/function/helper.mcfunction";
    const originalMain = join(source, "datapacks", packName, mainPath);
    const originalRegion = join(new JavaWorld(source).dimensionDir("minecraft:overworld"), "region/r.0.0.mca");
    const regionHash = hash(readFileSync(originalRegion));
    const files = [
      { path: `packs/${packName}/${mainPath}`, originalSha256: hash(readFileSync(originalMain)), sha256: hash(replacementFunction) },
      { path: `packs/${packName}/${helperPath}`, originalSha256: null, sha256: hash(replacementHelper) },
    ];
    write(join(rewrites, files[0]!.path), replacementFunction);
    write(join(rewrites, files[1]!.path), replacementHelper);
    const proof = { scenario: "tier3-fixture", failedBefore: true, java: "passed", bedrock: "passed", runs: 3, converter: "fixture" };
    const functionIds = ["demo:main", "demo:helper"];
    const functionItem = {
      id: "function", status: "adopted", differences: ["チーム作成をスコアの設定に置き換えた"],
      target: { kind: "function", pack: packName, functions: functionIds }, files,
      warnings: refs(w => w.where.startsWith(`${packName} ${mainPath}:`)),
      verification: { ...proof, sha256: jsonHash(["function", packName, functionIds, files.map(f => [f.path, f.originalSha256, f.sha256])]) },
    };
    const dimension = "minecraft:overworld";
    const head = blocks[0]!.pos;
    const chainOriginal = jsonHash(blocks.slice(0, 2).map(b => [dimension, b.pos, b.kind, b.facing, b.conditional ?? false, b.alwaysActive, b.command]));
    const chainHash = jsonHash(replacementChain);
    const chainItem = {
      id: "chain", status: "adopted", differences: ["チーム作成を内部スコアの設定に置き換えた"],
      target: { kind: "chain", dimension, head }, commands: replacementChain, originalSha256: chainOriginal, sha256: chainHash,
      warnings: refs(w => w.where.startsWith("minecraft:overworld (2, -57, 2)")),
      verification: { ...proof, sha256: jsonHash(["chain", dimension, head, chainOriginal, chainHash]) },
    };
    const bedrockPath = "data/demo/function/bedrock.mcfunction";
    const script = `import type { Rewrite } from "silkport";
export default { functions: { "demo:bedrock"(call) { call.scores.set("fixture_bedrock", "t", 1); } } } satisfies Rewrite;
`;
    const replaced = [{ path: `packs/${packName}/${bedrockPath}`, originalSha256: hash(originalBedrock + "\n"), sha256: null }];
    write(join(rewrites, "bedrock/fixture.ts"), script);
    const bedrockItem = {
      id: "bedrock", status: "adopted", differences: ["チーム作成を Script API の実装に置き換えた"],
      target: { kind: "bedrock", pack: packName, functions: ["demo:bedrock"], script: "bedrock/fixture.ts" }, files: replaced,
      script: { path: "bedrock/fixture.ts", sha256: hash(script) },
      warnings: refs(w => w.where.startsWith(`${packName} ${bedrockPath}:`)),
      verification: { ...proof, java: "reference", sha256: jsonHash(["bedrock", packName, ["demo:bedrock"], replaced.map(f => [f.path, f.originalSha256]), "bedrock/fixture.ts", hash(script)]) },
    };
    expect(bedrockItem.warnings.length).toBeGreaterThan(0);
    expect(functionItem.warnings.length).toBeGreaterThan(0);
    expect(chainItem.warnings.length).toBeGreaterThan(0);
    const apply = (entries: unknown[]) => write(join(rewrites, "rewrites.json"), JSON.stringify({ schemaVersion: 1, rewrites: entries }));
    const badHelper = "team add unsupported\n";
    const badFiles = [files[0]!, { ...files[1]!, sha256: hash(badHelper) }];
    write(join(rewrites, files[1]!.path), badHelper);
    apply([
      { ...functionItem, id: "stale", files: [{ ...files[0]!, originalSha256: "0".repeat(64) }, badFiles[1]] },
      { ...chainItem, id: "missing-proof", verification: undefined },
      { ...functionItem, id: "unverified-bytes", files: badFiles },
      { ...functionItem, id: "new-action", files: badFiles, verification: { ...proof, sha256: jsonHash(["function", packName, functionIds, badFiles.map(f => [f.path, f.originalSha256, f.sha256])]) } },
    ]);
    const rejected = run("rejected", rewrites);
    expect(rejected.report.rewrites).toEqual([
      expect.objectContaining({ id: "stale", status: "unsupported", reason: expect.stringContaining("元のハッシュ") }),
      expect.objectContaining({ id: "missing-proof", status: "unsupported", reason: expect.stringContaining("検証の記録") }),
      expect.objectContaining({ id: "unverified-bytes", status: "unsupported", reason: expect.stringContaining("検証の記録と書き直しのハッシュ") }),
      expect.objectContaining({ id: "new-action", status: "unsupported", reason: expect.stringContaining("要対応") }),
    ]);
    expect(rejected.report.warnings.filter(w => w.code !== "TIER3_REWRITE_REJECTED")).toEqual(baseline.report.warnings);
    expect(rejected.markdown).toContain("TIER3_REWRITE_REJECTED");
    const play = async (world: string) => {
      const bds = await BedrockServer.start({ world, worldSettings: "preserve" });
      try {
        await bds.waitForLog(line => line.includes(INIT_LOG_MARK), 15_000, "world initialization");
        for (const command of triggers) expect((await bds.exec(command)).ok).toBe(true);
        await waitBedrockTicks(bds, 10);
        const { scores } = await observeBedrock(bds, observe);
        return { t: { fixture_chain: scores?.t?.fixture_chain, fixture_function: scores?.t?.fixture_function, fixture_bedrock: scores?.t?.fixture_bedrock } };
      } finally { await bds.stop(); }
    };
    expect(await play(rejected.out)).not.toEqual(expected);

    write(join(rewrites, files[1]!.path), replacementHelper);
    apply([functionItem, chainItem, bedrockItem]);
    const accepted = run("accepted", rewrites);
    expect(accepted.report.rewrites?.map(({ id, status }) => [id, status])).toEqual([["function", "adopted"], ["chain", "adopted"], ["bedrock", "adopted"]]);
    expect(accepted.report.warnings.filter(w => w.severity === "action")).toEqual([]);
    expect(accepted.markdown).toContain("Tier3 の書き直し");
    expect(accepted.markdown).toContain("tier3-fixture");
    expect(await play(accepted.out)).toEqual(expected);
    expect(hash(readFileSync(originalRegion))).toBe(regionHash);
    expect(read(originalMain)).toBe(originalFunction + "\n");
  } finally { rmSync(work, { recursive: true, force: true }); }
});

it("adopts one item that removes a recipe and changes a chain with its reader, and plays it in BDS (#1068)", async () => {
  await setupJavaGrammar(javaGrammarSources().find(source => source.version === "26.3")!);
  const work = mkdtempSync(join(paths.servers, "tier3-composite-"));
  const source = join(work, "source"), rewrites = join(work, "rewrites");
  const packName = "je2be-scenario", recipePath = "data/demo/recipe/key.json";
  const functionFile = (name: string) => `data/demo/function/${name}.mcfunction`;
  const recipe = JSON.stringify({ type: "minecraft:crafting_shapeless", ingredients: ["minecraft:stick"],
    result: { id: "minecraft:diamond", components: { "minecraft:custom_data": { fixture: 1 }, "!minecraft:rarity": {} } } });
  const original = { reader: ["execute if score opened t matches 1 run scoreboard players set read t 1"], trade: ["scoreboard players set traded t 0"] };
  // The trade stands in for the craft: the material in the container is taken, and the progress it led to is recorded.
  const replacement = {
    reader: ["execute if score unlocked t matches 1 run function demo:mark"],
    mark: ["scoreboard players set read t 1"],
    trade: [
      "execute store success score traded t if items block 12 -57 4 container.0 minecraft:stick",
      "execute if score traded t matches 1 run item replace block 12 -57 4 container.0 with minecraft:diamond",
    ],
  };
  const blocks: ScenarioCommandBlock[] = [
    { pos: [2, -57, 2], kind: "impulse", facing: "south", alwaysActive: false, command: "team add tiercomposite" },
    { pos: [2, -57, 3], kind: "chain", facing: "south", alwaysActive: true, conditional: true, command: "scoreboard players set opened t 1" },
    { pos: [6, -57, 2], kind: "impulse", facing: "south", alwaysActive: false, command: "function demo:reader" },
    { pos: [10, -57, 2], kind: "impulse", facing: "south", alwaysActive: false, command: "function demo:trade" },
  ];
  const commands = ["scoreboard players set opened t 0", "scoreboard players set unlocked t 1"];
  const steps = [2, 6, 10].map(x => `setblock ${x} -57 1 minecraft:redstone_block`);
  const picked = (scores: Record<string, Record<string, number>> | undefined) => ({ read: scores?.t?.read, traded: scores?.t?.traded });
  const pack = (functions: Record<string, string[]>) => ({ functions: Object.fromEntries(Object.entries(functions).map(([name, lines]) => [`demo:${name}`, lines])) });
  try {
    const java = await startScenarioJava(pack(original));
    try {
      const packDirectory = join(java.worldDirectory, "datapacks", packName);
      write(join(packDirectory, recipePath), recipe);
      await loadScenarioDatapack(java, pack(original), []);
      await java.exec("tick freeze");
      await java.exec("scoreboard objectives add t dummy");
      for (const name of ["read", "traded"]) await java.exec(`scoreboard players set ${name} t 0`);
      await java.exec('setblock 12 -57 4 minecraft:barrel{Items:[{Slot:0b,id:"minecraft:stick",count:1}]}');
      await javaAction(java, { commandBlocks: blocks }, []);
      await java.dump({});
      cpSync(java.worldDirectory, source, { recursive: true });
      const play = async () => {
        for (const command of steps) { await javaAction(java, { run: command }, []); await javaTicks(java, 4); }
        return picked((await observeJava(java, { scores: ["t"] }, [])).scores);
      };
      // The original chain opens the way to the reader; crafting itself is not played here.
      expect(await play()).toEqual({ read: 1, traded: 0 });
      rmSync(join(packDirectory, recipePath));
      await loadScenarioDatapack(java, pack(replacement), []);
      for (const x of [2, 6, 10]) await javaAction(java, { run: `setblock ${x} -57 1 minecraft:air` }, []);
      await javaTicks(java, 4);
      await java.exec("scoreboard players set read t 0");
      for (const [index, command] of commands.entries()) await java.exec(`data merge block ${blocks[index]!.pos.join(" ")} {Command:${JSON.stringify(command)}}`);
      expect(await play()).toEqual({ read: 1, traded: 1 });
    } finally { await java.stop(); }

    const dimension = "minecraft:overworld", head = blocks[0]!.pos;
    const ids = Object.keys(replacement).map(name => `demo:${name}`);
    const functionFiles = Object.entries(replacement).map(([name, lines]) => {
      const path = `packs/${packName}/${functionFile(name)}`, body = lines.join("\n") + "\n";
      write(join(rewrites, path), body);
      return { path, originalSha256: name in original ? hash(readFileSync(join(source, "datapacks", packName, functionFile(name)))) : null, sha256: hash(body) };
    });
    const removed = [{ path: `packs/${packName}/${recipePath}`, originalSha256: hash(recipe), sha256: null }];
    const originalSha256 = jsonHash(blocks.slice(0, 2).map(b => [dimension, b.pos, b.kind, b.facing, b.conditional ?? false, b.alwaysActive, b.command]));
    const rows = (files: { path: string; originalSha256: string | null; sha256: string | null }[]) => files.map(f => [f.path, f.originalSha256, f.sha256]);
    const digests = [
      jsonHash(["chain", dimension, head, originalSha256, jsonHash(commands)]),
      jsonHash(["function", packName, ids, rows(functionFiles)]),
      jsonHash(["definition", packName, rows(removed)]),
    ];
    const baseline = convertCli(source, join(work, "baseline"));
    const warnings = baseline.report.warnings.filter(w => w.severity === "action").map(({ code, where }) => ({ code, where }));
    expect(warnings).toContainEqual({ code: "DP_RECIPE_UNSUPPORTED", where: `${packName} ${recipePath}` });
    expect(warnings.some(({ where }) => where.startsWith(`${dimension} (2, -57, 2)`))).toBe(true);
    const entry = {
      id: "composite", status: "adopted", differences: ["クラフトを樽での交換に置き換えた"], warnings,
      target: { kind: "composite", targets: [
        { kind: "chain", dimension, head }, { kind: "function", pack: packName, functions: ids }, { kind: "definition", pack: packName, paths: [recipePath] },
      ] },
      parts: [{ commands, originalSha256, sha256: jsonHash(commands) }, { files: functionFiles }, { files: removed }],
      verification: { scenario: "tier3-composite", failedBefore: true, java: "passed", bedrock: "passed", runs: 3, converter: "fixture", sha256: jsonHash(["composite", digests]) },
    };
    write(join(rewrites, "rewrites.json"), JSON.stringify({ schemaVersion: 1, rewrites: [
      { ...entry, id: "stale", parts: [...entry.parts.slice(0, 2), { files: [{ ...removed[0], originalSha256: "0".repeat(64) }] }] }, entry,
    ] }));
    const converted = convertCli(source, join(work, "converted"), rewrites);
    expect(converted.report.rewrites).toMatchObject([
      { id: "stale", status: "unsupported", reason: expect.stringContaining("元のハッシュ") }, { id: "composite", status: "adopted" },
    ]);
    expect(converted.report.warnings.filter(w => w.severity === "action").map(w => w.code)).toEqual(["TIER3_REWRITE_REJECTED"]);
    expect(converted.markdown).toContain(`${recipePath}（無効化）`);
    expect(read(join(source, "datapacks", packName, recipePath))).toBe(recipe);
    const play = async (world: string) => {
      const bds = await BedrockServer.start({ world, worldSettings: "preserve" });
      try {
        await bds.waitForLog(line => line.includes(INIT_LOG_MARK), 15_000, "world initialization");
        for (const command of steps) { expect((await bds.exec(command)).ok).toBe(true); await waitBedrockTicks(bds, 10); }
        return picked((await observeBedrock(bds, { scores: ["t"] })).scores);
      } finally { await bds.stop(); }
    };
    expect(await play(baseline.out)).toEqual({ read: 0, traded: 0 });
    expect(await play(converted.out)).toEqual({ read: 1, traded: 1 });
  } finally { rmSync(work, { recursive: true, force: true }); }
});
