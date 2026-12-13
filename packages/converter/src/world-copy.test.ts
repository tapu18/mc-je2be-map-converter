import { execFileSync } from "node:child_process";
import { constants, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { assertPlainWorldTree, copyWorldTree } from "./world-copy.ts";

vi.mock("node:fs", { spy: true });

const dirs: string[] = [];
const fixture = () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-world-copy-"));
  dirs.push(dir);
  const world = join(dir, "java");
  mkdirSync(world);
  return { world, copy: join(dir, "copy"), outside: join(dir, "outside.txt") };
};
afterEach(() => { vi.clearAllMocks(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it("固定長のバッファで、バッファより大きいファイルと空のファイルを同じ内容に複製する", () => {
  const { world, copy } = fixture();
  const large = Buffer.concat([Buffer.alloc(64 * 1024, 1), Buffer.alloc(64 * 1024, 2), Buffer.from([3])]);
  mkdirSync(join(world, "region"));
  writeFileSync(join(world, "region", "r.0.0.mca"), large);
  writeFileSync(join(world, "empty"), "");
  vi.clearAllMocks();
  copyWorldTree(world, copy);
  expect(readFileSync).not.toHaveBeenCalled();
  expect(Math.max(...vi.mocked(readSync).mock.calls.map(([, buffer]) => buffer.byteLength))).toBe(64 * 1024);
  expect(readFileSync(join(copy, "region", "r.0.0.mca")).equals(large)).toBe(true);
  expect(readFileSync(join(copy, "empty"))).toHaveLength(0);
});

it("項目数（ファイルとディレクトリ）と総バイト数は上限ちょうどまで受け付け、超えたら拒否する", () => {
  const { world, copy } = fixture();
  mkdirSync(join(world, "data"));
  writeFileSync(join(world, "data", "a"), "1234");
  writeFileSync(join(world, "b"), "567");
  const exact = { entries: 3, bytes: 7 };
  for (const run of [(limits: typeof exact) => assertPlainWorldTree(world, limits), (limits: typeof exact) => copyWorldTree(world, copy, limits)]) {
    expect(() => run({ ...exact, entries: 2 })).toThrow(/ファイル数が上限（2 件）/);
    rmSync(copy, { recursive: true, force: true });
    expect(() => run({ ...exact, bytes: 6 })).toThrow(/総サイズが上限（6 バイト）/);
    rmSync(copy, { recursive: true, force: true });
    expect(() => run(exact)).not.toThrow();
  }
  expect(readFileSync(join(copy, "data", "a"), "utf8")).toBe("1234");
});

it("検査の後に伸びたファイルも、実際に読んだ量で上限を確かめる", async () => {
  const { world, copy } = fixture();
  const file = join(world, "level.dat");
  writeFileSync(file, "1234");
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
  vi.mocked(openSync).mockImplementationOnce((path, flags) => {
    actual.appendFileSync(file, "5");
    return actual.openSync(path, flags!);
  });
  expect(() => copyWorldTree(world, copy, { entries: 1, bytes: 4 })).toThrow(/総サイズが上限/);
});

it.skipIf(process.platform === "win32")("検査の後にリンクや FIFO へ差し替えられても辿らず、待ち続けない", async () => {
  const { lstatSync: actualLstat } = await vi.importActual<typeof import("node:fs")>("node:fs");
  const replaceAfterCheck = (world: string, replace: (file: string) => void) => {
    const file = join(world, "level.dat");
    writeFileSync(file, "inside");
    vi.mocked(lstatSync).mockImplementationOnce(((path: string) => {
      const stat = actualLstat(path);
      rmSync(file);
      replace(file);
      return stat;
    }) as typeof lstatSync);
  };
  const linked = fixture();
  writeFileSync(linked.outside, "outside");
  replaceAfterCheck(linked.world, file => symlinkSync(linked.outside, file));
  expect(() => copyWorldTree(linked.world, linked.copy)).toThrow(expect.objectContaining({ code: "ELOOP" }));
  expect(existsSync(join(linked.copy, "level.dat"))).toBe(false);
  expect(Number(vi.mocked(openSync).mock.calls.at(-1)![1]) & constants.O_NOFOLLOW).toBe(constants.O_NOFOLLOW);

  const piped = fixture();
  replaceAfterCheck(piped.world, file => execFileSync("mkfifo", [file]));
  expect(() => copyWorldTree(piped.world, piped.copy)).toThrow(/通常ファイルでない/);
});
