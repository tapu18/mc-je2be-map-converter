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

it("adopts a verified function and chain through the CLI and plays them in BDS", async () => {
  await setupJavaGrammar(javaGrammarSources().find(source => source.version === "26.3")!);
  const work = mkdtempSync(join(paths.servers, "tier3-rewrites-"));
  const source = join(work, "source");
  const rewrites = join(work, "rewrites");
  const cli = join(repoRoot, "packages/converter/src/cli.ts");
  const run = (name: string, bundle?: string) => {
    const out = join(work, name);
    execFileSync(process.execPath, [cli, "convert", source, "--out", out, ...(bundle ? ["--rewrites", bundle] : [])], { stdio: "pipe", timeout: 180_000 });
    return { out, report: JSON.parse(read(out + ".report.json")) as ConvertReport & { warnings: ReportWarning[] }, markdown: read(out + ".report.md") };
  };
  const originalFunction = "execute store success score fixture_function t run team add tierfn";
  const pack = { functions: { "demo:main": [originalFunction] } };
  const blocks: ScenarioCommandBlock[] = [
    { pos: [2, -57, 2], kind: "impulse", facing: "south", alwaysActive: false, command: "team add tierchain" },
    { pos: [2, -57, 3], kind: "chain", facing: "south", alwaysActive: true, conditional: true, command: "scoreboard players set fixture_chain t 1" },
    { pos: [8, -57, 2], kind: "impulse", facing: "south", alwaysActive: false, command: "function demo:main" },
  ];
  const triggers = [2, 8].map(x => `setblock ${x} -57 1 minecraft:redstone_block`);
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
      for (const name of ["fixture_function", "fixture_chain"]) await java.exec(`scoreboard players set ${name} t 0`);
      await javaAction(java, { commandBlocks: blocks }, []);
      await java.dump({});
      cpSync(java.worldDirectory, source, { recursive: true });
      for (const command of triggers) await javaAction(java, { run: command }, []);
      await javaTicks(java, 10);
      expected = (await observeJava(java, observe, [])).scores;
      expect(expected).toEqual({ t: { fixture_chain: 1, fixture_function: 1 } });
      const rewrittenPack = { functions: { "demo:main": [replacementFunction.trim()], "demo:helper": [replacementHelper.trim()] } };
      await loadScenarioDatapack(java, rewrittenPack, []);
      for (const x of [2, 8]) await javaAction(java, { run: `setblock ${x} -57 1 minecraft:air` }, []);
      await javaTicks(java, 4);
      for (const name of ["fixture_function", "fixture_chain"]) await java.exec(`scoreboard players set ${name} t 0`);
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
        return { t: { fixture_chain: scores?.t?.fixture_chain, fixture_function: scores?.t?.fixture_function } };
      } finally { await bds.stop(); }
    };
    expect(await play(rejected.out)).not.toEqual(expected);

    write(join(rewrites, files[1]!.path), replacementHelper);
    apply([functionItem, chainItem]);
    const accepted = run("accepted", rewrites);
    expect(accepted.report.rewrites?.map(({ id, status }) => [id, status])).toEqual([["function", "adopted"], ["chain", "adopted"]]);
    expect(accepted.report.warnings.filter(w => w.severity === "action")).toEqual([]);
    expect(accepted.markdown).toContain("Tier3 の書き直し");
    expect(accepted.markdown).toContain("tier3-fixture");
    expect(await play(accepted.out)).toEqual(expected);
    expect(hash(readFileSync(originalRegion))).toBe(regionHash);
    expect(read(originalMain)).toBe(originalFunction + "\n");
  } finally { rmSync(work, { recursive: true, force: true }); }
});
