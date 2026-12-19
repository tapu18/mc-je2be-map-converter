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

/**
 * Read every entry of a ZIP data pack into memory after checking the archive as a whole:
 * archive and declared expanded size, entry count, paths, file types, encryption, compression method,
 * and for each file the real inflated size (bounded by the declared one) and CRC32.
 */
function readZipEntries(source: string, limits: ZipLimits): ZipEntry[] {
  if (statSync(source).size > limits.bytes) throw new Error("ZIP compressed size limit exceeded");
  const entries = new AdmZip(source).getEntries();
  if (entries.length > limits.files) throw new Error("ZIP file count limit exceeded");
  let total = 0;
  const seen = new Set<string>();
  for (const entry of entries) {
    const name = entry.entryName;
    const parts = name.replace(/\/$/, "").split("/");
    if (name.includes("\\") || hasUnsafeSegment(parts.join("/")) || parts[0]!.includes(":") || hasUnsafeType(entry, entry.isDirectory)) throw new Error(`unsafe ZIP entry: ${name}`);
    const normalized = parts.join("/");
    if (seen.has(normalized)) throw new Error(`duplicate ZIP entry: ${name}`);
    seen.add(normalized);
    total += entry.header.size;
    if (total > limits.bytes) throw new Error("ZIP expanded size limit exceeded");
    if (isUnsupportedEntry(entry)) throw new Error("unsupported ZIP entry");
  }
  return entries.map(entry => {
    const name = entry.entryName.replace(/\/$/, "");
    if (entry.isDirectory) return { name, directory: true, data: Buffer.alloc(0) };
    return { name, directory: false, data: readEntryData(entry) };
  });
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
