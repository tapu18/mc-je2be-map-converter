import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { expect, it } from "vitest";
import { INIT_LOG_MARK, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { writeWorldZip } from "@je2be/converter/zip";
import { BedrockServer } from "./bedrock.ts";
import { JavaServer } from "./java.ts";
import { paths, repoRoot } from "./paths.ts";

function digest(dir: string): string {
  const hash = createHash("sha256");
  const walk = (path: string): void => {
    for (const name of readdirSync(path).sort()) {
      const file = join(path, name);
      if (statSync(file).isDirectory()) walk(file);
      else { hash.update(relative(dir, file)); hash.update(readFileSync(file)); }
    }
  };
  walk(dir); return hash.digest("hex");
}

it("converts a world directory and a distribution ZIP through the CLI without changing its source", async () => {
  await setupJavaGrammar(javaGrammarSources().find(s => s.version === "26.3")!);
  const java = await JavaServer.start();
  try {
    await java.exec("scoreboard objectives add t dummy");
    await java.exec("scoreboard players set kept t 42");
    await java.exec("scoreboard players set zero t 0");
    await java.exec('setblock 2 -60 2 minecraft:command_block[facing=south]{Command:"data get storage fixture:missing",auto:0b}');
    await java.dump({});
  } finally { await java.stop(); }
  const work = mkdtempSync(join(paths.servers, "cli-output-"));
  const source = join(work, "java");
  cpSync(join(paths.javaServer, "je2be-test"), source, { recursive: true });
  const before = digest(source);
  const cli = join(repoRoot, "packages/converter/src/cli.ts");
  type Result = { status: string; report: string; markdown: string; output: string; clearConfirmed: boolean; datapacks: unknown };
  const invoke = (output: string) => JSON.parse(execFileSync(process.execPath, [cli, "convert", source, "--out", output], { encoding: "utf8", timeout: 600_000 })) as Result;
  // 利用者と同じコマンドで、配布 ZIP だけを渡す（#911）。
  const invokeZip = (input: string) => JSON.parse(execFileSync("npm", ["run", "--silent", "convert:world", "--", input], { cwd: repoRoot, encoding: "utf8", timeout: 600_000 })) as Result;
  try {
    const directory = join(work, "directory");
    const dirResult = invoke(directory);
    expect(existsSync(join(directory, "level.dat"))).toBe(true);
    expect(existsSync(join(directory, "db"))).toBe(true);
    expect(dirResult).toMatchObject({ status: "partial", clearConfirmed: false });
    // 標準出力の診断は件数だけ。全件は report のファイルにある（#784）。
    expect(dirResult.datapacks).toMatchObject({ diagnostics: { total: 0, reasons: {} } });
    expect(JSON.parse(readFileSync(dirResult.report, "utf8"))).toMatchObject({ datapacks: { diagnostics: [] } });
    const archive = join(work, "fixture.mcworld");
    const distribution = join(work, "fixture.zip");
    cpSync(source, join(work, "distribution", "配布ワールド"), { recursive: true });
    writeWorldZip(join(work, "distribution"), distribution);
    const distributionHash = createHash("sha256").update(readFileSync(distribution)).digest("hex");
    const zipResult = invokeZip(distribution);
    expect(zipResult.output).toBe(archive);
    const names = execFileSync("unzip", ["-Z1", archive], { encoding: "utf8" }).split("\n");
    expect(names).toContain("level.dat");
    expect(names.some(n => n.startsWith("db/"))).toBe(true);
    expect(names).toContain("world_behavior_packs.json");
    for (const prefix of ["", "behavior_packs/je2be_init/"]) for (const name of ["LICENSE.geyser.txt", "NOTICE.geyser.txt", "THIRD_PARTY_NOTICES.md"]) {
      expect(names.filter(entry => entry === prefix + name)).toHaveLength(1);
    }
    const report = JSON.parse(readFileSync(zipResult.report, "utf8")) as { commands: { counts: { unsupported: number } }; limitations: string[] };
    expect(report.commands.counts.unsupported).toBe(1);
    expect(report.limitations.length).toBeGreaterThan(0);
    expect(zipResult.markdown).toBe(`${archive}.report.md`);
    expect(readFileSync(zipResult.markdown, "utf8")).toContain("CMD_NOT_NATIVE");
    // 変換した PC のパスを残さない（#1310）。
    for (const file of [dirResult.report, dirResult.markdown, zipResult.report, zipResult.markdown]) {
      const text = readFileSync(file, "utf8");
      for (const parent of [work, repoRoot, homedir()]) expect(text).not.toContain(parent);
    }
    const archiveHash = createHash("sha256").update(readFileSync(archive)).digest("hex");
    expect(() => invokeZip(distribution)).toThrow();
    expect(createHash("sha256").update(readFileSync(archive)).digest("hex")).toBe(archiveHash);
    expect(createHash("sha256").update(readFileSync(distribution)).digest("hex")).toBe(distributionHash);
    expect(digest(source)).toBe(before);
    const loaded = join(work, "loaded"); mkdirSync(loaded);
    execFileSync("unzip", ["-q", archive, "-d", loaded]);
    const bds = await BedrockServer.start({ world: loaded, worldSettings: "preserve", tickingArea: false });
    try {
      // 実験設定を補わずに、生成したパックが動く（#911）。
      await bds.waitForLog(l => l.includes(INIT_LOG_MARK), 10_000, "generated init pack without experiments");
      expect(bds.log.some(l => /Experiment\(s\) active:.*\bgtst\b/.test(l))).toBe(false);
      const scores = await bds.request<{ objective: string; scores: { participant: string; score: number }[] }[]>("scores");
      expect(scores.result?.find(o => o.objective === "t")?.scores.find(s => s.participant === "kept")?.score).toBe(42);
      expect(scores.result?.find(o => o.objective === "t")?.scores.find(s => s.participant === "zero")?.score).toBe(0);
    } finally { await bds.stop(); }
    if (process.env.JE2BE_ACCEPTANCE_ARTIFACTS) {
      const target = process.env.JE2BE_ACCEPTANCE_ARTIFACTS;
      mkdirSync(target, { recursive: true });
      cpSync(archive, join(target, "fixture.mcworld"), { force: false, errorOnExist: true });
      cpSync(zipResult.report, join(target, "fixture.report.json"), { force: false, errorOnExist: true });
      cpSync(zipResult.markdown, join(target, "fixture.report.md"), { force: false, errorOnExist: true });
    }
  } finally { rmSync(work, { recursive: true, force: true }); }
});
