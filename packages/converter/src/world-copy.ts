// 入力ワールドの作業コピー（#626）。シンボリックリンクと特殊ファイルを辿らずに拒否し、
// 通常ファイルとディレクトリだけを複製する。原本は読むだけで変更しない。
import { type Stats, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 入力ワールドの項目数（ファイルとディレクトリ）と総バイト数の上限（#837）。
 * 配布マップ 19 ワールドの最大は 6,242 ファイル・234,235,095 バイト（scripts/measure_world_limits.py）で、
 * ファイル数は約 16 倍、総量は約 36 倍の余裕を持たせた。
 */
export const WORLD_MAX_ENTRIES = 100_000;
export const WORLD_MAX_BYTES = 8 * 1024 * 1024 * 1024;
/** テストは小さな値を渡して境界を確かめる */
export type WorldLimits = { entries: number; bytes: number };
const DEFAULT_LIMITS: WorldLimits = { entries: WORLD_MAX_ENTRIES, bytes: WORLD_MAX_BYTES };

/** 項目数と総量を数え、上限を超えたらエラーにする。 */
function counter(limits: WorldLimits) {
  let entries = 0, bytes = 0;
  return {
    entry(): void {
      if (++entries > limits.entries) throw new Error(`入力ワールドのファイル数が上限（${limits.entries} 件）を超えています（変換しません）`);
    },
    bytes(size: number): void {
      bytes += size;
      if (bytes > limits.bytes) throw new Error(`入力ワールドの総サイズが上限（${limits.bytes} バイト）を超えています（変換しません）`);
    },
  };
}

/** 開いたファイルを固定長のバッファで写す。onBytes は書き込む前に読んだバイト数を受け取る。 */
export function copyOpenFile(from: number, to: number, onBytes?: (size: number) => void): void {
  const buffer = Buffer.allocUnsafe(64 * 1024);
  for (let size = readSync(from, buffer); size > 0; size = readSync(from, buffer)) {
    onBytes?.(size);
    writeFileSync(to, buffer.subarray(0, size));
  }
}

function walk(source: string, visit: (path: string, rel: string, stat: Stats) => void, rel = ""): void {
  for (const name of readdirSync(source).sort()) {
    const path = join(source, name);
    const relPath = rel ? `${rel}/${name}` : name;
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error(`入力ワールドにシンボリックリンクがあります（変換しません）: ${relPath}`);
    if (!stat.isDirectory() && !stat.isFile()) throw new Error(`入力ワールドに通常ファイルでない項目があります（変換しません）: ${relPath}`);
    visit(path, relPath, stat);
    if (stat.isDirectory()) walk(path, visit, relPath);
  }
}

function checkedRoot(root: string): void {
  // 指定されたワールドのディレクトリ自体は利用者の指定なので辿る。中身のリンクは辿らない。
  if (!statSync(root).isDirectory()) throw new Error(`入力ワールドがディレクトリではありません: ${root}`);
}

/** 入力ワールドの中にシンボリックリンクや特殊ファイルがあるか、件数・総量が上限を超えていればエラーにする。何も書かない。 */
export function assertPlainWorldTree(root: string, limits: WorldLimits = DEFAULT_LIMITS): void {
  checkedRoot(root);
  const count = counter(limits);
  walk(root, (_path, _rel, stat) => {
    count.entry();
    if (stat.isFile()) count.bytes(stat.size);
  });
}

/**
 * 入力ワールドを destination（未作成）に複製する。シンボリックリンク・特殊ファイルや上限の超過を見つけたら途中で止めてエラーにする。
 * 途中まで作った destination の片付けは呼び出し側が持つ作業ディレクトリごと行う。
 */
export function copyWorldTree(source: string, destination: string, limits: WorldLimits = DEFAULT_LIMITS): void {
  checkedRoot(source);
  mkdirSync(destination);
  const count = counter(limits);
  walk(source, (path, rel, stat) => {
    count.entry();
    const target = join(destination, rel);
    if (stat.isDirectory()) { mkdirSync(target); return; }
    // 検査と読み込みの間にリンクや FIFO へ差し替えられても、辿らず待たない（O_NOFOLLOW がない環境では検査のみ）。
    const from = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      if (!fstatSync(from).isFile()) throw new Error(`入力ワールドに通常ファイルでない項目があります（変換しません）: ${rel}`);
      const to = openSync(target, "wx");
      // 検査の後に伸びたファイルも数えるため、実際に読んだ量で総量を確かめる。
      try { copyOpenFile(from, to, count.bytes); } finally { closeSync(to); }
    } finally { closeSync(from); }
  });
}
