import AdmZip from "adm-zip";
import { Zip, ZipDeflate } from "fflate";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";

// Limits apply to the entire archive, including function bodies that are replaced by stubs.
export const ZIP_MAX_FILES = 10_000;
export const ZIP_MAX_BYTES = 256 * 1024 * 1024;
/** File count and total size limits. Tests pass small limits to check the boundary without creating 10,000 files (#767). */
export type ZipLimits = { files: number; bytes: number };
const DEFAULT_LIMITS: ZipLimits = { files: ZIP_MAX_FILES, bytes: ZIP_MAX_BYTES };

type ZipEntry = { name: string; directory: boolean; data: Buffer };

/** Empty, `.` or `..` path segments, including absolute paths. The name must use `/` separators. */
export const hasUnsafeSegment = (name: string): boolean => name.split("/").some(p => !p || p === "." || p === "..");

/** Symlinks, devices and entries whose Unix file type contradicts being a directory or a file. */
export function hasUnsafeType(entry: AdmZip.IZipEntry, directory: boolean): boolean {
  const type = (entry.header.attr >>> 16) & 0o170000;
  return type !== 0 && type !== (directory ? 0o040000 : 0o100000);
}

/** Encrypted, or compressed with anything but store and deflate. */
export const isUnsupportedEntry = (entry: AdmZip.IZipEntry): boolean => (entry.header.flags & 1) !== 0 || ![0, 8].includes(entry.header.method);

/** Inflate a file entry, bounded by its declared size, and check the size and CRC32. */
export function readEntryData(entry: AdmZip.IZipEntry): Buffer {
  const compressed = entry.getCompressedData();
  // A forged small size cannot make inflation exceed it: the output stops one byte past and fails the size check.
  const data = entry.header.method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: Math.max(1, entry.header.size + 1) });
  if (data.length !== entry.header.size || crc32(data) !== entry.header.crc) throw new Error("invalid ZIP entry size or checksum");
  return data;
}

/** Marks a name that could not be decoded. It never appears in a decoded entry name. */
export const UNDECODABLE = "\ufffd";
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const shiftJis = new TextDecoder("shift_jis", { fatal: true });

function tryDecode(bytes: Uint8Array, decoders: TextDecoder[]): string | undefined {
  for (const decoder of decoders) try { return decoder.decode(bytes); } catch { /* try the next encoding */ }
  return undefined;
}

/**
 * Decode an entry name and use `/` separators. Names without the UTF-8 flag are tried as UTF-8, then CP932 (ZIPs made by Japanese Windows) (#911).
 * The second byte of a CP932 character can equal `\`, so separators are replaced after decoding.
 * Undecodable path segments are kept with an `UNDECODABLE` mark, so callers can accept them where they are not used (#911).
 */
export function decodeEntryName(raw: Uint8Array, utf8Flag: boolean): string {
  const decoders = utf8Flag ? [utf8] : [utf8, shiftJis];
  const name = tryDecode(raw, decoders)
    ?? Buffer.from(raw).toString("latin1").split("/").map(part => tryDecode(Buffer.from(part, "latin1"), decoders) ?? part + UNDECODABLE).join("/");
  return name.replaceAll("\\", "/");
}

/** AdmZip rejects duplicate decoded names, so give it a byte-for-byte decoder: different raw names never collide before `decodeEntryName`. */
const lossless = { efs: false, encode: (text: string) => Buffer.from(text, "latin1"), decode: (bytes: Buffer) => bytes.toString("latin1") };

export type NamedZipEntry = { name: string; entry: AdmZip.IZipEntry };

/** Open a ZIP and decode every entry name with `decodeEntryName`. Directory names keep their trailing `/`. */
export function openZipEntries(source: string | Buffer): NamedZipEntry[] {
  const archive = new AdmZip(source, { decoder: lossless } as Partial<AdmZip.InitOptions>);
  return archive.getEntries().map(entry => ({ name: decodeEntryName(entry.rawEntryName, (entry.header.flags & 0x800) !== 0), entry }));
}

/** macOS Finder metadata (`__MACOSX/`), which is not part of the archived content. */
export const isMacMetadata = (name: string): boolean => name.startsWith("__MACOSX/");

/** A relative path, with `/` separators, that could leave the destination or not be a portable file name. */
export const isUnsafePath = (name: string): boolean => hasUnsafeSegment(name) || name.includes("\0") || name.includes(":");

/**
 * Read every entry of a ZIP data pack into memory after checking the archive as a whole:
 * archive and declared expanded size, entry count, paths, file types, encryption, compression method,
 * and for each file the real inflated size (bounded by the declared one) and CRC32.
 * Names are decoded like distribution ZIPs (UTF-8 or CP932, `\` separators), and `__MACOSX/` metadata is skipped (#1140).
 */
function readZipEntries(source: string, limits: ZipLimits): ZipEntry[] {
  if (statSync(source).size > limits.bytes) throw new Error("ZIP compressed size limit exceeded");
  const all = openZipEntries(source);
  if (all.length > limits.files) throw new Error("ZIP file count limit exceeded");
  const entries = all.filter(({ name }) => !isMacMetadata(name)).map(({ name, entry }) => ({ name: name.replace(/\/$/, ""), directory: name.endsWith("/"), entry }));
  let total = 0;
  const seen = new Set<string>();
  for (const { name, directory, entry } of entries) {
    if (name.includes(UNDECODABLE)) throw new Error(`undecodable ZIP entry name: ${name}`);
    if (isUnsafePath(name) || hasUnsafeType(entry, directory)) throw new Error(`unsafe ZIP entry: ${name}`);
    if (seen.has(name)) throw new Error(`duplicate ZIP entry: ${name}`);
    seen.add(name);
    total += entry.header.size;
    if (total > limits.bytes) throw new Error("ZIP expanded size limit exceeded");
    if (isUnsupportedEntry(entry)) throw new Error("unsupported ZIP entry");
  }
  return entries.map(({ name, directory, entry }) => directory ? { name, directory, data: Buffer.alloc(0) } : { name, directory, data: readEntryData(entry) });
}

/** Files of a ZIP data pack by path, with the checks of `readZipEntries`. */
export function readDatapackZip(source: string, limits: ZipLimits = DEFAULT_LIMITS): Map<string, Buffer> {
  return new Map(readZipEntries(source, limits).filter(entry => !entry.directory).map(entry => [entry.name, entry.data]));
}

/** Files of a folder data pack by path, under the same file count and total size limits as ZIPs. Links are rejected. */
export function readDatapackDirectory(source: string, limits: ZipLimits = DEFAULT_LIMITS): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  let count = 0, total = 0;
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const key = prefix + entry.name, path = join(dir, entry.name);
      if (++count > limits.files) throw new Error("datapack file count limit exceeded");
      if (entry.isSymbolicLink()) throw new Error(`datapack symlink: ${key}`);
      if (entry.isDirectory()) walk(path, key + "/");
      else if (entry.isFile()) {
        total += lstatSync(path).size;
        if (total > limits.bytes) throw new Error("datapack size limit exceeded");
        files.set(key, readFileSync(path));
      }
    }
  };
  walk(source, "");
  return files;
}

export function extractDatapackZip(source: string, destination: string, limits: ZipLimits = DEFAULT_LIMITS): void {
  const entries = readZipEntries(source, limits);
  mkdirSync(destination); // exclusive: never alter an existing destination
  try {
    for (const entry of entries) {
      const target = join(destination, ...entry.name.split("/"));
      if (entry.directory) { mkdirSync(target, { recursive: true }); continue; }
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, entry.name.endsWith(".mcfunction") ? "# je2be: validation-only function placeholder\n" : entry.data, { flag: "wx" });
    }
  } catch (error) { rmSync(destination, { recursive: true, force: true }); throw error; }
}

export function writeWorldZip(world: string, output: string): void {
  // Snapshot the entry paths before creating the archive, which can itself be inside the world.
  const files: { path: string; rel: string }[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), rel = prefix + name, stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new Error(`symlink in world: ${path}`);
      if (stat.isDirectory()) walk(path, rel + "/");
      else if (stat.isFile()) files.push({ path, rel });
      else throw new Error(`unsupported world entry: ${path}`);
    }
  };
  walk(world, "");
  // fflate writes classic ZIP headers, whose count, sizes and offsets have fixed widths.
  if (files.length > 0xffff) throw new Error("world ZIP entry count exceeds classic ZIP limit");
  const maxZipBytes = 0xffffffff;
  const outputFd = openSync(output, "wx");
  try {
    try {
      const buffer = Buffer.allocUnsafe(64 * 1024);
      const mtime = new Date();
      let written = 0;
      const zip = new Zip((error, chunk) => {
        if (error) throw error;
        written += chunk.length;
        if (written > maxZipBytes) throw new Error("world ZIP size exceeds classic ZIP limit");
        writeFileSync(outputFd, chunk);
      });
      for (const { path, rel } of files) {
        const inputFd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        try {
          const stat = fstatSync(inputFd);
          if (!stat.isFile()) throw new Error(`unsupported world entry: ${path}`);
          if (stat.size > maxZipBytes) throw new Error(`world entry size exceeds classic ZIP limit: ${path}`);
          const entry = new ZipDeflate(rel);
          entry.mtime = mtime;
          zip.add(entry);
          for (let bytes = readSync(inputFd, buffer); bytes > 0; bytes = readSync(inputFd, buffer)) {
            if (entry.size + bytes > maxZipBytes) throw new Error(`world entry size exceeds classic ZIP limit: ${path}`);
            entry.push(buffer.subarray(0, bytes));
          }
          entry.push(buffer.subarray(0, 0), true);
        } finally {
          closeSync(inputFd);
        }
      }
      zip.end();
    } finally {
      closeSync(outputFd);
    }
  } catch (error) {
    rmSync(output, { force: true });
    throw error;
  }
}
