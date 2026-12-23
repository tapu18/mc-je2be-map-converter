import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { extractWorldZip, type WorldZipLimits } from "./world-zip.ts";
import { decodeEntryName, extractDatapackZip, readDatapackZip } from "./zip.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** 名前のバイト列をそのまま書いた ZIP（adm-zip の書き込みは名前を直すため使わない）。utf8 なら UTF-8 フラグを立てる。attr は Unix の種類を含む属性。 */
function zip(entries: [name: string | Buffer, data: string | Buffer, attr?: number][], utf8 = true): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content, attr = 0] of entries) {
    const key = Buffer.from(name as string), data = Buffer.from(content as string), packed = deflateRawSync(data);
    const common = Buffer.alloc(26); // 版からエクストラ長まで。ローカルとセントラルで同じ並び。
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(utf8 ? 0x800 : 0, 2);
    common.writeUInt16LE(8, 4);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(key.length, 22);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(attr, 6);
    tail.writeUInt32LE(offset, 10);
    const local = Buffer.concat([Buffer.from("PK\x03\x04"), common, key, packed]);
    locals.push(local);
    centrals.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00"), common, tail, key]));
    offset += local.length;
  }
  const central = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.write("PK\x05\x06");
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}
function extract(data: Buffer, limits?: WorldZipLimits): { files: string[]; world: string } {
  const dir = mkdtempSync(join(tmpdir(), "je2be-world-zip-"));
  dirs.push(dir);
  writeFileSync(join(dir, "in.zip"), data);
  const world = join(dir, "world");
  try { extractWorldZip(join(dir, "in.zip"), world, limits); } finally {
    expect(readFileSync(join(dir, "in.zip"))).toEqual(data);
    expect(readdirSync(dir).filter(name => name !== "world")).toEqual(["in.zip"]);
  }
  return { world, files: readdirSync(world, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => join(e.parentPath, e.name).slice(world.length + 1).replaceAll("\\", "/")).sort() };
}
// 「表示」の CP932。「表」の 2 バイト目は \ と同じ 0x5C。
const hyouji = Buffer.from([0x95, 0x5c, 0x8e, 0xa6]);
const sjis = (...parts: (string | Buffer)[]) => Buffer.concat(parts.map(part => Buffer.from(part as string)));

it("level.dat のあるディレクトリだけを展開する", () => {
  const { files, world } = extract(zip([["はじめに.txt", "x"], ["配布/ワールド/level.dat", "level"], ["配布/ワールド/region/r.0.0.mca", "region"],
    ["配布/リソースパック.zip", "not read"], ["__MACOSX/配布/level.dat", "mac"]]));
  expect(files).toEqual(["level.dat", "region/r.0.0.mca"]);
  expect(readFileSync(join(world, "level.dat"), "utf8")).toBe("level");
});

it("UTF-8 フラグのない CP932 の名前と、\\ 区切りを復号する", () => {
  const { files } = extract(zip([[sjis(hyouji, "\\level.dat"), "level"], [sjis(hyouji, "\\datapacks\\", hyouji, ".txt"), "pack"]], false));
  expect(files).toEqual(["datapacks/表示.txt", "level.dat"]);
  expect(decodeEntryName(Buffer.from("表示/a"), false)).toBe("表示/a");
});

it("復号できない名前は、ワールドの外側なら許し、中なら変換しない", () => {
  const bad = Buffer.from([0xff, 0xfe]);
  expect(extract(zip([[sjis(bad, "/level.dat"), "level"]], false)).files).toEqual(["level.dat"]);
  expect(() => extract(zip([["level.dat", "level"], [sjis("datapacks/", bad), "x"]], false))).toThrow(/文字コード/);
});

it("直下にワールドがなければ、入れ子の ZIP から段数の上限まで探す", () => {
  const inner = zip([["w/level.dat", "inner"]]);
  expect(extract(zip([["パック.zip", zip([["pack.mcmeta", "{}"]])], ["ワールド.zip", inner]])).files).toEqual(["level.dat"]);
  const limits = { files: 100, bytes: 1e6, single: 1e6, depth: 1 };
  expect(() => extract(zip([["a.zip", zip([["b.zip", inner]])]]), limits)).toThrow(/見つかりません/);
});

it("ワールドが複数なら候補を示して止まり、なければその旨を示す", () => {
  expect(() => extract(zip([["b/level.dat", "x"], ["a/level.dat", "x"]]))).toThrow(/複数あります[^]*- a\/\n- b\/$/);
  expect(() => extract(zip([["1.zip", zip([["level.dat", "x"]])], ["2.zip", zip([["w/level.dat", "x"]])]]))).toThrow(/- 1\.zip → （ZIP の直下）\n- 2\.zip → w\/$/);
  expect(() => extract(zip([["readme.txt", "x"]]))).toThrow(/level\.dat）が見つかりません/);
  expect(() => extract(Buffer.from("not a zip"))).toThrow(/ZIP として読めません/);
});

it.each(["w/../../evil", "w//evil", "w/C:evil", "w/a\\..\\..\\evil"])("ワールドの外へ出得るパス %s を拒否し、何も展開しない", (name) => {
  expect(() => extract(zip([["w/level.dat", "x"], [name, "evil"]]))).toThrow(/安全でないパス/);
  expect(existsSync(join(dirs.at(-1)!, "world"))).toBe(false);
});

it("シンボリックリンク・重複・壊れたデータ・暗号化を拒否する", () => {
  expect(() => extract(zip([["level.dat", "x"], ["link", "/etc/passwd", (0o120777 << 16) >>> 0]]))).toThrow(/通常ファイルでない/);
  expect(() => extract(zip([["level.dat", "x"], ["a/b", "1"], ["a\\b", "2"]]))).toThrow(/同じ名前/);
  const broken = zip([["level.dat", "x".repeat(100)]]);
  const central = broken.indexOf("PK\x01\x02", 0, "latin1");
  broken.writeUInt32LE(1, central + 24); // 展開後のサイズを偽る。
  expect(() => extract(broken)).toThrow(/壊れています/);
  const encrypted = zip([["level.dat", "x"]]);
  encrypted.writeUInt16LE(0x801, encrypted.indexOf("PK\x01\x02", 0, "latin1") + 8);
  expect(() => extract(encrypted)).toThrow(/暗号化/);
});

it("件数・合計・1ファイルの上限を、入れ子の ZIP を含めて確かめる", () => {
  const data = zip([["level.dat", "12345"], ["a", "12345"]]);
  const limits = { files: 2, bytes: 10, single: data.length, depth: 2 };
  expect(extract(data, limits).files).toEqual(["a", "level.dat"]);
  expect(() => extract(data, { ...limits, files: 1 })).toThrow(/ファイル数が上限/);
  expect(() => extract(data, { ...limits, bytes: 9 })).toThrow(/総サイズが上限/);
  expect(() => extract(data, { ...limits, single: data.length - 1 })).toThrow(/ZIP のサイズが上限/);
  const large = zip([["level.dat", "0".repeat(10_000)]]);
  expect(() => extract(large, { ...limits, bytes: 1e6, single: 9_999 })).toThrow(/ファイルが上限/);
  const nested = zip([["in.zip", data]]);
  const nestedLimits = { files: 3, bytes: data.length + 10, single: Math.max(data.length, nested.length), depth: 2 };
  expect(extract(nested, nestedLimits).files).toEqual(["a", "level.dat"]);
  expect(() => extract(nested, { ...nestedLimits, files: 2 })).toThrow(/ファイル数が上限/);
  expect(() => extract(nested, { ...nestedLimits, bytes: data.length + 9 })).toThrow(/総サイズが上限/);
});

describe("データパック ZIP も配布 ZIP と同じ名前の扱いで読む（#1140）", () => {
  function pack(data: Buffer): string {
    const dir = mkdtempSync(join(tmpdir(), "je2be-pack-zip-"));
    dirs.push(dir);
    writeFileSync(join(dir, "pack.zip"), data);
    return join(dir, "pack.zip");
  }

  it("CP932 の名前・\\ 区切りを復号し、__MACOSX/ を除く", () => {
    const path = pack(zip([["pack.mcmeta", "{}"], ["data\\demo\\function\\a.mcfunction", "say a\n"], ["data\\", ""],
      [sjis(hyouji, ".txt"), "readme"], [sjis("__MACOSX/", hyouji, ".txt"), "mac"], ["__MACOSX/link", "/etc/passwd", (0o120777 << 16) >>> 0]], false));
    const files = readDatapackZip(path);
    expect([...files.keys()].sort()).toEqual(["data/demo/function/a.mcfunction", "pack.mcmeta", "表示.txt"]);
    expect(files.get("表示.txt")!.toString()).toBe("readme");
    const out = join(dirs.at(-1)!, "out");
    extractDatapackZip(path, out);
    expect(readdirSync(out, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => join(e.parentPath, e.name).slice(out.length + 1).replaceAll("\\", "/")).sort())
      .toEqual(["data/demo/function/a.mcfunction", "pack.mcmeta", "表示.txt"]);
    expect(readFileSync(join(out, "表示.txt"), "utf8")).toBe("readme");
  });

  it.each(["data\\..\\..\\evil", "/absolute", "data//a", "data/C:evil", "a\0b"])("安全でないパス %s を拒否し、何も展開しない", name => {
    const path = pack(zip([["pack.mcmeta", "{}"], [name, "evil"]], false));
    expect(() => readDatapackZip(path)).toThrow(/unsafe ZIP entry/);
    const out = join(dirs.at(-1)!, "out");
    expect(() => extractDatapackZip(path, out)).toThrow(/unsafe ZIP entry/);
    expect(existsSync(out)).toBe(false);
  });

  it("復号できない名前・区切り違いの重複・リンク・壊れたデータを拒否する", () => {
    expect(() => readDatapackZip(pack(zip([[Buffer.from([0xff, 0xfe]), "x"]], false)))).toThrow(/undecodable/);
    expect(() => readDatapackZip(pack(zip([["a/b", "1"], ["a\\b", "2"]])))).toThrow(/duplicate/);
    expect(() => readDatapackZip(pack(zip([["link", "/etc/passwd", (0o120777 << 16) >>> 0]])))).toThrow(/unsafe ZIP entry/);
    const broken = zip([["a", "x".repeat(100)]]);
    broken.writeUInt32LE(1, broken.indexOf("PK\x01\x02", 0, "latin1") + 24);
    expect(() => readDatapackZip(pack(broken))).toThrow(/larger than 2 bytes/); // 偽りのサイズ + 1 で展開を止める。
  });

  it("__MACOSX/ の項目も件数の上限に数える", () => {
    const path = pack(zip([["pack.mcmeta", "{}"], ["__MACOSX/._pack.mcmeta", "mac"]]));
    expect(readDatapackZip(path, { files: 2, bytes: 1e6 }).size).toBe(1);
    expect(() => readDatapackZip(path, { files: 1, bytes: 1e6 })).toThrow(/count limit/);
  });
});
