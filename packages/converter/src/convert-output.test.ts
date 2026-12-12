import { unzipSync, strFromU8 } from "fflate";
import { gzipSync } from "node:zlib";
import { writeNbt } from "@je2be/core";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { checkedOutputPaths, convertOutput, packageMcworld } from "./convert-output.ts";
import { convertWorld, RUNTIME_HOST_BUNDLE } from "./convert.ts";
import { GEYSER_SOURCE } from "./geyser-source.ts";
import { copyWorldTree } from "./world-copy.ts";

// 変換の本体（Chunker）は動かさず、convertOutput が渡す作業コピーと回数だけを見る（#626）。
vi.mock("./convert.ts", async (original) => ({
  ...await original<typeof import("./convert.ts")>(),
  convertWorld: vi.fn(() => { throw new Error("convertWorld stub"); }),
}));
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
  writeFileSync(join(world, "level.dat"), "fixture level");
  writeFileSync(join(world, "db", "日本語.ldb"), "fixture database");
  const output = join(dir, "result.mcworld");
  packageMcworld(world, output);
  const entries = unzipSync(readFileSync(output));
  expect(Object.fromEntries(Object.entries(entries).map(([name, data]) => [name, strFromU8(data)]))).toEqual({ "level.dat": "fixture level", "db/日本語.ldb": "fixture database" });
  expect(readFileSync(join(world, "level.dat"), "utf8")).toBe("fixture level");
  const before = readFileSync(output);
  expect(() => packageMcworld(world, output)).toThrow(/exists/);
  expect(readFileSync(output)).toEqual(before);
});

it("rejects linked world entries without leaving an archive", () => {
  const { dir, world } = fixture();
  writeFileSync(join(dir, "outside"), "outside");
  symlinkSync(join(dir, "outside"), join(world, "linked"));
  const output = join(dir, "result.mcworld");
  expect(() => packageMcworld(world, output)).toThrow();
  expect(existsSync(output)).toBe(false);
});

it("fails clearly on missing assets and leaves neither output nor report", () => {
  const { dir, world } = fixture();
  writeFileSync(join(world, "level.dat"), gzipSync(writeNbt({ name: "", tag: { type: "compound", value: new Map([["Data", { type: "compound", value: new Map([["DataVersion", { type: "int", value: 5023 }]]) }]]) } }, "java")));
  const output = join(dir, "converted.mcworld");
  const missing = join(dir, "missing", "mappings.json");
  expect(() => convertOutput(world, output, { mappings: missing, commands: join(dir, "missing", "commands.json") })).toThrow(/必要な資材がありません/);
  expect(existsSync(output)).toBe(false);
  expect(existsSync(`${output}.report.json`)).toBe(false);
  expect(readdirSync(dir).sort()).toEqual(["java"]);
});

const levelDat = () => gzipSync(writeNbt({ name: "", tag: { type: "compound", value: new Map([["Data", { type: "compound", value: new Map([["DataVersion", { type: "int", value: 5023 }]]) }]]) } }, "java"));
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

  vi.mocked(existsSync).withImplementation(path => path !== RUNTIME_HOST_BUNDLE && actualExistsSync(path), () => {
    expect(() => convertOutput(world, join(dir, "converted.mcworld"), flags))
      .toThrow(/pack\/scripts\/main\.js.*npm run build:runtime-host/);
  });
  expect(convertWorld).not.toHaveBeenCalled();
  expect(copyWorldTree).not.toHaveBeenCalled();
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
