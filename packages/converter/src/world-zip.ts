// 配布 ZIP からの Java ワールドの取り出し（#911）。level.dat のあるディレクトリを探し、その中だけを展開する。
// 名前・種類・件数・展開サイズ・CRC を確かめ、原本の ZIP は読むだけで変更しない。
import AdmZip from "adm-zip";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { WORLD_MAX_BYTES, WORLD_MAX_ENTRIES } from "./world-copy.ts";
import { hasUnsafeType, hasUnsafeSegment, isUnsupportedEntry, readEntryData } from "./zip.ts";

/**
 * files・bytes は、読む ZIP（入れ子を含む）の合計の項目数と、展開するものの合計サイズ。single は ZIP ファイルとその中の 1 ファイルの大きさ。
 * どれもメモリに載せるため、single は合計より小さくする。配布マップ 20 本の最大は ZIP 46 MB・1 ファイル 21 MB（#911）。
 * depth は入れ子の ZIP を開く段数。
 */
export type WorldZipLimits = { files: number; bytes: number; single: number; depth: number };
const DEFAULT_LIMITS: WorldZipLimits = { files: WORLD_MAX_ENTRIES, bytes: WORLD_MAX_BYTES, single: 1024 * 1024 * 1024, depth: 2 };

/** 復号できない名前の印。エントリ名には使えない文字として扱う。 */
const UNDECODABLE = "\ufffd";
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const shiftJis = new TextDecoder("shift_jis", { fatal: true });

function tryDecode(bytes: Uint8Array, decoders: TextDecoder[]): string | undefined {
  for (const decoder of decoders) try { return decoder.decode(bytes); } catch { /* 次の文字コードを試す */ }
  return undefined;
}

/**
 * エントリ名を復号し、区切りを / にそろえる。UTF-8 フラグのない名前は UTF-8、CP932（日本語版 Windows の ZIP）の順に試す。
 * CP932 は 2 バイト目に \ と同じ値を含むため、区切りは復号の後に置き換える。
 */
export function decodeEntryName(raw: Uint8Array, utf8Flag: boolean): string {
  const decoders = utf8Flag ? [utf8] : [utf8, shiftJis];
  // 読めないのがワールドの外側のディレクトリ名だけなら変換できるので、名前ごとに印を付けて残す。
  const name = tryDecode(raw, decoders)
    ?? Buffer.from(raw).toString("latin1").split("/").map(part => tryDecode(Buffer.from(part, "latin1"), decoders) ?? part + UNDECODABLE).join("/");
  return name.replaceAll("\\", "/");
}

type Entry = { name: string; entry: AdmZip.IZipEntry };
type World = { label: string; root: string; entries: Entry[] };

/** AdmZip は復号した名前の重複を拒否するため、別の名前が同じ文字化けにならないよう 1 バイトずつ写す復号を渡す。 */
const lossless = { efs: false, encode: (text: string) => Buffer.from(text, "latin1"), decode: (bytes: Buffer) => bytes.toString("latin1") };

function budget(limits: WorldZipLimits) {
  let files = 0, bytes = 0;
  return {
    files(count: number): void {
      files += count;
      if (files > limits.files) throw new Error(`ZIP のファイル数が上限（${limits.files} 件）を超えています（変換しません）`);
    },
    read({ name, entry }: Entry): Buffer {
      if (hasUnsafeType(entry, false)) throw new Error(`ZIP に通常ファイルでない項目があります（変換しません）: ${name}`);
      if (isUnsupportedEntry(entry)) throw new Error(`ZIP に暗号化または未対応の圧縮方式のファイルがあります（変換しません）: ${name}`);
      const size = entry.header.size;
      if (size > limits.single) throw new Error(`ZIP 内のファイルが上限（${limits.single} バイト）を超えています（変換しません）: ${name}`);
      bytes += size;
      if (bytes > limits.bytes) throw new Error(`ZIP の展開後の総サイズが上限（${limits.bytes} バイト）を超えています（変換しません）`);
      try { return readEntryData(entry); } catch (error) { throw new Error(`ZIP 内のファイルが壊れています（変換しません）: ${name}`, { cause: error }); }
    },
  };
}

/** ZIP の中のワールドを探す。なければ、入れ子の ZIP の中を探す。 */
function findWorlds(zip: string | Buffer, label: string, depth: number, limits: WorldZipLimits, use: ReturnType<typeof budget>): World[] {
  let entries: Entry[];
  try {
    const archive = new AdmZip(zip, { decoder: lossless } as Partial<AdmZip.InitOptions>);
    use.files(archive.getEntryCount());
    entries = archive.getEntries().map(entry => ({ name: decodeEntryName(entry.rawEntryName, (entry.header.flags & 0x800) !== 0), entry }));
  } catch (error) {
    if (error instanceof Error && !error.message.startsWith("ADM-ZIP")) throw error;
    throw new Error(`ZIP として読めません: ${label || "入力"}`, { cause: error });
  }
  const files = entries.filter(({ name }) => !name.endsWith("/") && !name.startsWith("__MACOSX/"));
  const worlds = files.filter(({ name }) => /(^|\/)level\.dat$/.test(name)).map(({ name }) => {
    const root = name.slice(0, -"level.dat".length);
    return { label: label + (root || "（ZIP の直下）"), root, entries: files.filter(file => file.name.startsWith(root)) };
  });
  if (worlds.length || depth === 0) return worlds;
  return files.filter(({ name }) => /\.zip$/i.test(name))
    .flatMap(file => findWorlds(use.read(file), `${label}${file.name} → `, depth - 1, limits, use));
}

/** 配布 ZIP にあるただ 1 つのワールドを destination（未作成）に展開する。失敗時の片付けは呼び出し側が作業ディレクトリごと行う。 */
export function extractWorldZip(source: string, destination: string, limits: WorldZipLimits = DEFAULT_LIMITS): void {
  if (statSync(source).size > limits.single) throw new Error(`ZIP のサイズが上限（${limits.single} バイト）を超えています（変換しません）`);
  const use = budget(limits);
  const worlds = findWorlds(source, "", limits.depth, limits, use);
  if (worlds.length === 0) throw new Error("ZIP に Java 版のワールド（level.dat）が見つかりません");
  if (worlds.length > 1) {
    throw new Error(`ZIP にワールドが複数あります。変換するものを展開し、level.dat のあるディレクトリを指定してください:\n${worlds.map(world => `- ${world.label}`).sort().join("\n")}`);
  }
  const { root, entries } = worlds[0]!;
  const seen = new Set<string>();
  for (const file of entries) {
    const rel = file.name.slice(root.length);
    if (rel.includes(UNDECODABLE)) throw new Error(`ZIP 内のファイル名の文字コードを判別できません（UTF-8・CP932 以外）: ${file.name}`);
    if (hasUnsafeSegment(rel) || rel.includes("\0") || rel.includes(":")) throw new Error(`ZIP に安全でないパスがあります（変換しません）: ${file.name}`);
    if (seen.has(rel)) throw new Error(`ZIP に同じ名前のファイルが複数あります（変換しません）: ${file.name}`);
    seen.add(rel);
  }
  mkdirSync(destination);
  for (const file of entries) {
    const target = join(destination, ...file.name.slice(root.length).split("/"));
    const data = use.read(file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data, { flag: "wx" });
  }
}
