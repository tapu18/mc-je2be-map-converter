import AdmZip from "adm-zip";
import { crc32, gzipSync } from "node:zlib";
import { writeNbt } from "@je2be/core";
import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { checkedOutputPaths, convertOutput, defaultOutputPath, packageMcworld, publishArchive } from "./convert-output.ts";
import { collectInitialStorage, convertWorld } from "./convert.ts";
import { JavaWorld } from "./java-world.ts";
import { runtimeHostPaths } from "./runtime-host-bundle.ts";
import { fixedJavaDataVersion, loadJavaGrammars } from "./java-grammars.ts";
import { GEYSER_SOURCE } from "./geyser-source.ts";
import { copyWorldTree } from "./world-copy.ts";
import { writeWorldZip } from "./zip.ts";

// 変換の本体（Chunker）は動かさず、convertOutput が渡す作業コピーと回数だけを見る（#626）。
vi.mock("./convert.ts", async (original) => ({
  ...await original<typeof import("./convert.ts")>(),
  convertWorld: vi.fn(() => { throw new Error("convertWorld stub"); }),
}));
vi.mock("./java-grammars.ts", async (original) => {
  const actual = await original<typeof import("./java-grammars.ts")>();
  return { ...actual, loadJavaGrammars: vi.fn(actual.loadJavaGrammars) };
});
vi.mock("node:fs", { spy: true });
vi.mock("./world-copy.ts", async (original) => {
  const actual = await original<typeof import("./world-copy.ts")>();
  return { ...actual, copyWorldTree: vi.fn(actual.copyWorldTree) };
});

const dirs: string[] = [];
const fixture = () => { const dir = mkdtempSync(join(tmpdir(), "je2be-output-unit-")); dirs.push(dir); const world = join(dir, "java"); mkdirSync(world); return { dir, world }; };
afterEach(() => { vi.mocked(convertWorld).mockClear(); vi.mocked(copyWorldTree).mockClear(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it("rejects existing outputs, input overlap, report collisions and aliases into the input", () => {
  const { dir, world } = fixture();
  expect(() => checkedOutputPaths(world, world)).toThrow();
  expect(() => checkedOutputPaths(world, join(world, "converted.mcworld"))).toThrow(/重ならない/);
  const output = join(dir, "converted.mcworld");
  expect(() => checkedOutputPaths(world, output, output)).toThrow(/重なって/);
  writeFileSync(output, "existing");
  expect(() => checkedOutputPaths(world, output)).toThrow(/既に/);
  expect(readFileSync(output, "utf8")).toBe("existing");
  symlinkSync(world, join(dir, "alias"));
  expect(() => checkedOutputPaths(world, join(dir, "alias", "converted.mcworld"))).toThrow(/重ならない/);
});

it("packages files at the world root with Unicode paths and never overwrites an archive", () => {
  const { dir, world } = fixture();
  mkdirSync(join(world, "db"));
  const database = Buffer.concat([Buffer.alloc(64 * 1024, 1), Buffer.alloc(64 * 1024, 2), Buffer.from([0xff])]);
  const level = Buffer.from("fixture level");
  writeFileSync(join(world, "level.dat"), level);
  writeFileSync(join(world, "db", "日本語.ldb"), database);
  writeFileSync(join(world, "db", "empty"), "");
  const output = join(dir, "result.mcworld");
  packageMcworld(world, output);
  const expected = new Map([["db/empty", Buffer.alloc(0)], ["db/日本語.ldb", database], ["level.dat", level]]);
  const entries = new AdmZip(output).getEntries();
  expect(entries.map(entry => entry.entryName)).toEqual([...expected.keys()]);
  for (const entry of entries) {
    const bytes = expected.get(entry.entryName)!;
    expect(entry.getData()).toEqual(bytes);
    expect(entry.header.crc).toBe(crc32(bytes));
  }
  expect(readFileSync(join(world, "level.dat"))).toEqual(level);
  const before = readFileSync(output);
  expect(() => packageMcworld(world, output)).toThrow(/exists/);
  expect(() => writeWorldZip(world, output)).toThrow(expect.objectContaining({ code: "EEXIST" }));
  expect(readFileSync(output)).toEqual(before);
});

it("rejects linked world entries without leaving an archive", () => {
  const { dir, world } = fixture();
  writeFileSync(join(dir, "outside"), "outside");
  symlinkSync(join(dir, "outside"), join(world, "linked"));
  const output = join(dir, "result.mcworld");
  expect(() => packageMcworld(world, output)).toThrow(/symlink in world/);
  expect(existsSync(output)).toBe(false);
});

it.skipIf(process.platform === "win32")("rejects a special file when packaging a world", () => {
  const { dir, world } = fixture();
  execFileSync("mkfifo", [join(world, "pipe")]);
  const output = join(dir, "result.mcworld");
  expect(() => packageMcworld(world, output)).toThrow(/unsupported world entry/);
  expect(existsSync(output)).toBe(false);
});

it("removes a partially written archive and allows a retry after a write error", async () => {
  const { dir, world } = fixture();
  writeFileSync(join(world, "level.dat"), "fixture level");
  const output = join(dir, "result.mcworld");
  const { statSync, writeFileSync: actualWriteFileSync } = await vi.importActual<typeof import("node:fs")>("node:fs");
  const failure = Object.assign(new Error("simulated disk full"), { code: "ENOSPC" });
  let bytesBeforeFailure = 0;
  vi.mocked(writeFileSync)
    .mockImplementationOnce(actualWriteFileSync)
    .mockImplementationOnce(() => {
      bytesBeforeFailure = statSync(output).size;
      throw failure;
    });

  expect(() => writeWorldZip(world, output)).toThrow(failure);
  expect(bytesBeforeFailure).toBeGreaterThan(0);
  expect(existsSync(output)).toBe(false);
  writeWorldZip(world, output);
  expect(new AdmZip(output).readAsText("level.dat")).toBe("fixture level");
});

it("fails clearly on missing assets and leaves neither output nor report", () => {
  const { dir, world } = fixture();
  writeFileSync(join(world, "level.dat"), gzipSync(writeNbt({ name: "", tag: { type: "compound", value: new Map([["Data", { type: "compound", value: new Map([["DataVersion", { type: "int", value: fixedJavaDataVersion }]]) }]]) } }, "java")));
  const output = join(dir, "converted.mcworld");
  const missing = join(dir, "missing", "mappings.json");
  expect(() => convertOutput(world, output, { mappings: missing, commands: join(dir, "missing", "commands.json") })).toThrow(/必要な資材がありません/);
  expect(existsSync(output)).toBe(false);
  expect(existsSync(`${output}.report.json`)).toBe(false);
  expect(readdirSync(dir).sort()).toEqual(["java"]);
});

const levelDat = (dataVersion = fixedJavaDataVersion) => gzipSync(writeNbt({ name: "", tag: { type: "compound", value: new Map([["Data", { type: "compound", value: new Map([["DataVersion", { type: "int", value: dataVersion }]]) }]]) } }, "java"));
/** 資材の検査を通す仮の資材。中身は使わない（convertWorld は差し替え済み）。 */
const assets = (dir: string): Record<string, string> => {
  const asset = join(dir, "assets");
  mkdirSync(asset);
  for (const name of ["java", "chunker.jar", "commands.json", "blocks.json", "LICENSE.geyser.txt", "NOTICE.txt"]) writeFileSync(join(asset, name), "");
  writeFileSync(join(asset, "mappings.json"), JSON.stringify({ source: GEYSER_SOURCE }));
  return { java: join(asset, "java"), chunker: join(asset, "chunker.jar"), commands: join(asset, "commands.json"), blocks: join(asset, "blocks.json"), mappings: join(asset, "mappings.json") };
};

it("reports the build command for a missing runtime bundle before staging or running Chunker", async () => {
  const { dir, world } = fixture();
  writeFileSync(join(world, "level.dat"), levelDat());
  const flags = assets(dir);
  const before = readdirSync(dir).sort();
  const { existsSync: actualExistsSync } = await vi.importActual<typeof import("node:fs")>("node:fs");

  vi.mocked(existsSync).withImplementation(path => path !== runtimeHostPaths().bundle && actualExistsSync(path), () => {
    expect(() => convertOutput(world, join(dir, "converted.mcworld"), flags))
      .toThrow(/pack\/scripts\/main\.js.*npm run build:runtime-host/);
  });
  expect(convertWorld).not.toHaveBeenCalled();
  expect(copyWorldTree).not.toHaveBeenCalled();
  expect(readdirSync(dir).sort()).toEqual(before);
});

it("ソースの変更後に古いランタイムのまま変換すると、変わったソースと再ビルドの手順を示して止まる（#1024）", async () => {
  const { dir, world } = fixture();
  writeFileSync(join(world, "level.dat"), levelDat());
  const flags = assets(dir);
  const before = readdirSync(dir).sort();
  const { readFileSync: actualReadFileSync } = await vi.importActual<typeof import("node:fs")>("node:fs");
  const { stamp } = runtimeHostPaths();
  // 今の main.js を作ったときの記録のうち、runtime-host のソース1件だけを別の内容のハッシュにする（ビルド後にソースが変わった状態）。
  const recorded = JSON.parse(actualReadFileSync(stamp, "utf8")) as { inputs: Record<string, string> };
  expect(recorded.inputs["packages/runtime-host/src/main.ts"]).toMatch(/^[0-9a-f]{64}$/);
  const stale = JSON.stringify({ ...recorded, inputs: { ...recorded.inputs, "packages/runtime-host/src/main.ts": "0".repeat(64) } });
  vi.mocked(readFileSync).withImplementation(((path: string, options: BufferEncoding) =>
    path === stamp ? stale : actualReadFileSync(path, options)) as typeof readFileSync, () => {
    expect(() => convertOutput(world, join(dir, "converted.mcworld"), flags))
      .toThrow(/packages\/runtime-host\/src\/main\.ts.*再び npm run build:runtime-host/);
  });
  expect(convertWorld).not.toHaveBeenCalled();
  expect(copyWorldTree).not.toHaveBeenCalled();
  expect(readdirSync(dir).sort()).toEqual(before);
});

it("Geyser の対応表が固定版と違えば、期待・実際の版と作り直すコマンドを示す（#1024）", () => {
  const { dir, world } = fixture();
  writeFileSync(join(world, "level.dat"), levelDat());
  const flags = assets(dir);
  writeFileSync(flags.mappings!, JSON.stringify({ source: { ...GEYSER_SOURCE, revision: "0123456789abcdef0123456789abcdef01234567" } }));
  const before = readdirSync(dir).sort();
  let message = "";
  try { convertOutput(world, join(dir, "converted.mcworld"), flags); } catch (error) { message = (error as Error).message; }
  expect(message).toContain(`期待 ${GEYSER_SOURCE.repository}@${GEYSER_SOURCE.revision}`);
  expect(message).toContain("実際 https://github.com/GeyserMC/mappings@0123456789abcdef0123456789abcdef01234567");
  expect(message).toContain("npm run setup:converter -- --accept-mojang-eula");
  expect(message).toContain("npm run setup:mappings");
  expect(convertWorld).not.toHaveBeenCalled();
  expect(readdirSync(dir).sort()).toEqual(before);
});

const links: [string, (dir: string, world: string) => void][] = [
  ["直下のファイル", (dir, world) => symlinkSync(join(dir, "outside.txt"), join(world, "linked.txt"))],
  ["直下のディレクトリ", (dir, world) => symlinkSync(join(dir, "outside-dir"), join(world, "linked"))],
  ["level.dat", (dir, world) => { rmSync(join(world, "level.dat")); writeFileSync(join(dir, "outside.txt"), levelDat()); symlinkSync(join(dir, "outside.txt"), join(world, "level.dat")); }],
  ["datapacks/ 内のファイル", (dir, world) => symlinkSync(join(dir, "outside.txt"), join(world, "datapacks", "linked.zip"))],
  ["datapacks/ 内のディレクトリ", (dir, world) => symlinkSync(join(dir, "outside-dir"), join(world, "datapacks", "linked"))],
  ["パック内のファイル", (dir, world) => symlinkSync(join(dir, "outside.txt"), join(world, "datapacks", "pack", "data.mcfunction"))],
];
it.skipIf(process.platform === "win32").each(links)("入力ワールドの %s のシンボリックリンクを辿らずに拒否し、出力・レポート・一時ディレクトリを残さない", (_, link) => {
  const { dir, world } = fixture();
  writeFileSync(join(world, "level.dat"), levelDat());
  mkdirSync(join(world, "datapacks", "pack"), { recursive: true });
  writeFileSync(join(dir, "outside.txt"), "outside");
  mkdirSync(join(dir, "outside-dir"));
  link(dir, world);
  const flags = assets(dir);
  const before = readdirSync(dir).sort();
  const output = join(dir, "converted.mcworld");
  expect(() => convertOutput(world, output, flags)).toThrow(/シンボリックリンク/);
  expect(readdirSync(dir).sort()).toEqual(before);
  expect(convertWorld).not.toHaveBeenCalled();
  expect(copyWorldTree).not.toHaveBeenCalled();
});

it.skipIf(process.platform === "win32")("入力ワールドの特殊ファイル（FIFO）も読まずに拒否する", () => {
  const { dir, world } = fixture();
  writeFileSync(join(world, "level.dat"), levelDat());
  execFileSync("mkfifo", [join(world, "pipe")]);
  const flags = assets(dir);
  const before = readdirSync(dir).sort();
  expect(() => convertOutput(world, join(dir, "converted"), flags)).toThrow(/通常ファイルでない/);
  expect(readdirSync(dir).sort()).toEqual(before);
});

it.skipIf(process.platform === "win32")("コピー中に見つかったリンクも辿らず、作業コピーを片付ける", () => {
  const { dir, world } = fixture();
  mkdirSync(join(world, "region"));
  writeFileSync(join(world, "region", "r.0.0.mca"), "region");
  writeFileSync(join(dir, "outside.txt"), "outside");
  symlinkSync(join(dir, "outside.txt"), join(world, "z-linked"));
  const destination = join(dir, "copy");
  expect(() => copyWorldTree(world, destination)).toThrow(/シンボリックリンク/);
  expect(existsSync(join(destination, "z-linked"))).toBe(false);
});

it("入力ワールドは1回だけ作業コピーし、convertWorld には書き換えてよいコピーとして渡す", () => {
  const { dir, world } = fixture();
  writeFileSync(join(world, "level.dat"), levelDat());
  mkdirSync(join(world, "datapacks", "pack"), { recursive: true });
  writeFileSync(join(world, "datapacks", "pack", "pack.mcmeta"), "{}");
  const flags = assets(dir);
  const before = readdirSync(dir).sort();
  let staged: string[] = [];
  vi.mocked(convertWorld).mockImplementationOnce((javaDir) => {
    staged = readdirSync(javaDir, { recursive: true, encoding: "utf8" }).sort();
    throw new Error("convertWorld stub");
  });
  expect(() => convertOutput(world, join(dir, "converted.mcworld"), flags)).toThrow(/stub/);
  expect(copyWorldTree).toHaveBeenCalledTimes(1);
  expect(convertWorld).toHaveBeenCalledTimes(1);
  const [javaDir, , options] = vi.mocked(convertWorld).mock.calls[0]!;
  expect(vi.mocked(copyWorldTree).mock.calls[0]).toEqual([world, javaDir]);
  expect(dirname(javaDir)).not.toBe(dirname(world));
  expect(options.ownedInput).toBe(true);
  expect(staged).toEqual(["datapacks", "datapacks/pack", "datapacks/pack/pack.mcmeta", "level.dat"]);
  // 失敗しても原本は変わらず、作業ディレクトリも残さない。
  expect(readdirSync(dir).sort()).toEqual(before);
  expect(readFileSync(join(world, "datapacks", "pack", "pack.mcmeta"), "utf8")).toBe("{}");
});

it("明示した --commands / --blocks だけを、自動選択より優先する指定として convertWorld に渡す（#843）", () => {
  const { dir, world } = fixture();
  writeFileSync(join(world, "level.dat"), levelDat());
  const flags = assets(dir);
  expect(() => convertOutput(world, join(dir, "converted"), flags)).toThrow(/stub/);
  expect(vi.mocked(convertWorld).mock.calls[0]![2].rewrite?.overrides).toEqual({ commandsJson: flags.commands, blocksJson: flags.blocks });
});

it("版を決められないワールドでは、明示した --commands を黙って無視せず変換前に断る（#843）", () => {
  const { dir, world } = fixture();
  writeFileSync(join(world, "level.dat"), levelDat(1));
  expect(() => convertOutput(world, join(dir, "converted"), assets(dir))).toThrow(/--commands の文法を DataVersion 1 /);
  expect(convertWorld).not.toHaveBeenCalled();
});

it.each([
  [3700, /未導入.*DataVersion 3700、Java 1\.20\.4.*npm run setup:converter -- --accept-mojang-eula 1\.20\.4 /],
  [3698, /未導入.*DataVersion 3698、Java 1\.20\.3.*npm run setup:converter -- --accept-mojang-eula 1\.20\.3 /],
  [3463, /対象外の版.*DataVersion 3463.*Java 1\.20\.3〜/],
  [3465, /対象外の版.*DataVersion 3465.*Java 1\.20\.3〜/],
  [3578, /対象外の版.*DataVersion 3578.*Java 1\.20\.3〜/],
])("文法のないワールド（DataVersion %s）は、未導入の対応版と対象外の版を分けて案内する（#944）", (dataVersion, message) => {
  const { dir, world } = fixture();
  writeFileSync(join(world, "level.dat"), levelDat(dataVersion));
  const { commands: _, ...flags } = assets(dir);
  vi.mocked(loadJavaGrammars).mockReturnValueOnce([]);
  expect(() => convertOutput(world, join(dir, "converted"), flags)).toThrow(message);
  expect(convertWorld).not.toHaveBeenCalled();
});

it("標準出力用の結果は診断を理由ごとの件数にし、全件は JSON レポートに残す（#784）", () => {
  const { dir, world } = fixture();
  writeFileSync(join(world, "level.dat"), levelDat());
  const diagnostics = Array.from({ length: 5000 }, (_, i) => ({ pack: "big", path: `data/a/function/f${i}.mcfunction:1`,
    reason: i % 5 ? "item command unsupported" : "runtime command unsupported", command: `unique command ${i}` }));
  vi.mocked(convertWorld).mockImplementationOnce((_, out) => {
    mkdirSync(out);
    writeFileSync(join(out, "level.dat"), "bedrock");
    return { scores: { objectives: 0, participants: 0, skipped: [] }, storage: { entries: 0, errors: [] }, entities: { scheduled: 0, skipped: [], fields: [] },
      datapacks: { functions: 5000, omitted: ["recipe"], nativeLines: { delegated: 1, undelegated: 2 }, diagnostics } };
  });
  const result = convertOutput(world, join(dir, "converted"), assets(dir));
  expect(result.datapacks).toEqual({ functions: 5000, omitted: ["recipe"], nativeLines: { delegated: 1, undelegated: 2 },
    diagnostics: { total: 5000, reasons: { "runtime command unsupported": 1000, "item command unsupported": 4000 } } });
  // cli.ts はこの値をそのまま標準出力に出す。
  const stdout = JSON.stringify(result, null, 2);
  expect(stdout).not.toContain("unique command");
  expect(stdout.length).toBeLessThan(10_000);
  const report = JSON.parse(readFileSync(result.report, "utf8")) as { schemaVersion: number; datapacks: unknown; warnings: unknown[] };
  expect(report.schemaVersion).toBe(1);
  expect(report.datapacks).toEqual({ functions: 5000, omitted: ["recipe"], nativeLines: { delegated: 1, undelegated: 2 }, diagnostics });
  expect(report.warnings.length).toBeGreaterThanOrEqual(5000);
});

it.each(["zip", "directory"])("レポートに入力・出力・書き直しの親ディレクトリを書かない（%s、#1310）", (kind) => {
  const { dir } = fixture();
  const inputs = join(dir, "input-parent"), outputs = join(dir, "output-parent"), bundle = join(dir, "bundle-parent", "rewrites");
  const world = join(inputs, "配布 v1");
  for (const path of [join(world, "data"), outputs, bundle]) mkdirSync(path, { recursive: true });
  writeFileSync(join(world, "level.dat"), levelDat());
  writeFileSync(join(world, "data", "command_storage_bad.dat"), "bad");
  writeFileSync(join(bundle, "rewrites.json"), JSON.stringify({ schemaVersion: 1, rewrites: [{
    id: "one", status: "unsupported", target: { kind: "function", pack: "p", functions: ["a:b"] }, files: [], differences: [],
    reason: `ENOENT: open '${join(bundle, "packs", "a.mcfunction")}'`, summary: `記録は${join(inputs, "memo.txt")}`,
    verification: { log: join(homedir(), "logs", "run.txt") },
  }] }));
  const input = kind === "zip" ? join(inputs, "配布 v1.zip") : world;
  if (kind === "zip") writeWorldZip(world, input);
  vi.mocked(convertWorld).mockImplementationOnce((java, out) => {
    mkdirSync(out);
    writeFileSync(join(out, "level.dat"), "bedrock");
    // 実際の読み込みの失敗。理由に作業コピーのパスが入る。
    const errors = collectInitialStorage(new JavaWorld(java)).storageErrors;
    return { scores: { objectives: 0, participants: 0, skipped: [] }, storage: { entries: 0, errors }, entities: { scheduled: 0, skipped: [], fields: [] },
      datapacks: { functions: 0, omitted: [], nativeLines: { delegated: 0, undelegated: 0 }, diagnostics: [
        { pack: "p", path: "data/a/function/b.mcfunction:1", reason: `unknown failure at ${join(java, "level.dat")}`, command: "say /home 1/2", error: `open '${join(outputs, "x")}'` },
      ] } };
  });
  const output = join(outputs, "変換.mcworld");
  const result = convertOutput(input, output, { ...assets(dir), rewrites: bundle });
  expect(result).toMatchObject({ output, report: `${output}.report.json`, markdown: `${output}.report.md` });
  const json = readFileSync(result.report, "utf8"), markdown = readFileSync(result.markdown, "utf8");
  const report = JSON.parse(json) as Record<string, unknown>;
  expect(report).toMatchObject({ input: basename(input), output: "変換.mcworld", markdown: "変換.mcworld.report.md",
    storage: { errors: [{ source: join("data", "command_storage_bad.dat") }] },
    datapacks: { diagnostics: [{ reason: "unknown failure at level.dat", command: "say /home 1/2", error: "open 'x'" }] },
    rewrites: [{ reason: `ENOENT: open '${join("packs", "a.mcfunction")}'`, summary: "記録はmemo.txt" }] });
  expect(markdown).toContain("command_storage_bad.dat");
  // JSON の中では Windows の区切りがエスケープされるため、区切りをそろえて比べる。
  for (const text of [json, markdown]) {
    const normalized = text.replace(/[\\/]+/g, "/");
    for (const parent of [dir, inputs, outputs, dirname(bundle), homedir(), "input-parent", "output-parent", "bundle-parent", ".je2be-output-"]) {
      expect(normalized).not.toContain(parent.replace(/[\\/]+/g, "/"));
    }
  }
});

const linkFailure = (code: string) => () => { throw Object.assign(new Error(`simulated ${code}`), { code }); };
const stubConversion = () => vi.mocked(convertWorld).mockImplementationOnce((_, out) => {
  mkdirSync(out);
  writeFileSync(join(out, "level.dat"), "bedrock");
  return { scores: { objectives: 0, participants: 0, skipped: [] }, storage: { entries: 0, errors: [] }, entities: { scheduled: 0, skipped: [], fields: [] },
    datapacks: { functions: 0, omitted: [], nativeLines: { delegated: 0, undelegated: 0 }, diagnostics: [] } };
});

// EISDIR は、Windows が「その機能はない」と返したときに Node が出し得るコード（未確認）。コードを問わず写しに切り替わることを見る。
it.each(["EPERM", "EXDEV", "ENOSYS", "ENOTSUP", "EISDIR"])("ハードリンクが %s で失敗する出力先にも .mcworld を書き出す（#837）", (code) => {
  const { dir, world } = fixture();
  writeFileSync(join(world, "level.dat"), levelDat());
  const output = join(dir, "converted.mcworld");
  stubConversion();
  vi.mocked(linkSync).mockImplementationOnce(linkFailure(code));
  convertOutput(world, output, assets(dir));
  expect(new AdmZip(output).readAsText("level.dat")).toBe("bedrock");
  expect(readdirSync(dir).filter(name => name.startsWith(".je2be-output-"))).toEqual([]);
});

it.each([["ハードリンク", undefined], ["写し", "EPERM"]])("変換中に現れた同名のファイルを%sで上書きも削除もしない（#837）", (_, code) => {
  const { dir, world } = fixture();
  writeFileSync(join(world, "level.dat"), levelDat());
  const output = join(dir, "converted.mcworld");
  const flags = assets(dir);
  const before = readdirSync(dir);
  stubConversion();
  vi.mocked(linkSync).mockImplementationOnce((archive, target) => {
    writeFileSync(target, "other");
    if (code) linkFailure(code)();
    linkSync(archive, target);
  });
  expect(() => convertOutput(world, output, flags)).toThrow(expect.objectContaining({ code: "EEXIST" }));
  expect(readFileSync(output, "utf8")).toBe("other");
  // レポートと作業ディレクトリは残さない。
  expect(readdirSync(dir).sort()).toEqual([...before, "converted.mcworld"].sort());
});

it("写しの途中で失敗したら書きかけの出力を残さない（#837）", async () => {
  const { dir } = fixture();
  const archive = join(dir, "archive");
  const target = join(dir, "target.mcworld");
  writeFileSync(archive, Buffer.alloc(100 * 1024, 1));
  const { writeFileSync: actualWrite } = await vi.importActual<typeof import("node:fs")>("node:fs");
  vi.mocked(linkSync).mockImplementationOnce(linkFailure("EPERM"));
  vi.mocked(writeFileSync).mockImplementationOnce(actualWrite).mockImplementationOnce(linkFailure("ENOSPC"));
  expect(() => publishArchive(archive, target)).toThrow(expect.objectContaining({ code: "ENOSPC" }));
  expect(existsSync(target)).toBe(false);
  expect(existsSync(archive)).toBe(true);
});

it("配布 ZIP を受け取り、出力先を省略すると隣に ZIP の名前の .mcworld とレポートを作る（#911）", () => {
  const { dir } = fixture();
  const input = join(dir, "配布 v1.0.ZIP");
  const zip = new AdmZip();
  zip.addFile("ワールド/level.dat", levelDat());
  zip.addFile("ワールド/datapacks/pack/pack.mcmeta", Buffer.from("{}"));
  zip.writeZip(input);
  const original = readFileSync(input);
  const flags = assets(dir);
  stubConversion();
  const result = convertOutput(input, undefined, flags);
  expect(result.output).toBe(join(dir, "配布 v1.0.mcworld"));
  expect(new AdmZip(result.output).readAsText("level.dat")).toBe("bedrock");
  expect(JSON.parse(readFileSync(result.report, "utf8"))).toMatchObject({ input: "配布 v1.0.ZIP", dataVersion: fixedJavaDataVersion });
  expect(copyWorldTree).not.toHaveBeenCalled();
  expect(readFileSync(input)).toEqual(original);
  expect(readdirSync(dir).sort()).toEqual(["assets", "java", "配布 v1.0.ZIP", "配布 v1.0.mcworld", "配布 v1.0.mcworld.report.json", "配布 v1.0.mcworld.report.md"].sort());
  // 2回目は既存の出力を上書きしない。
  expect(() => convertOutput(input, undefined, flags)).toThrow(/出力が既にあります/);
});

it("ZIP にワールドがなければ、出力も作業ディレクトリも残さない（#911）", () => {
  const { dir } = fixture();
  const input = join(dir, "pack.zip");
  const zip = new AdmZip();
  zip.addFile("pack.mcmeta", Buffer.from("{}"));
  zip.writeZip(input);
  const flags = assets(dir);
  const before = readdirSync(dir).sort();
  expect(() => convertOutput(input, undefined, flags)).toThrow(/見つかりません/);
  expect(readdirSync(dir).sort()).toEqual(before);
  expect(convertWorld).not.toHaveBeenCalled();
});

it("ディレクトリの入力では、ディレクトリの名前をそのまま出力の名前にする（#911）", () => {
  const { dir } = fixture();
  mkdirSync(join(dir, "World v1.2"));
  expect(defaultOutputPath(join(dir, "World v1.2") + "/")).toBe(join(dir, "World v1.2.mcworld"));
});
