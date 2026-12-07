// 入力ワールドの作業コピー（#626）。シンボリックリンクと特殊ファイルを辿らずに拒否し、
// 通常ファイルとディレクトリだけを複製する。原本は読むだけで変更しない。
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function walk(source: string, visit: (path: string, rel: string, directory: boolean) => void, rel = ""): void {
  for (const name of readdirSync(source).sort()) {
    const path = join(source, name);
    const relPath = rel ? `${rel}/${name}` : name;
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error(`入力ワールドにシンボリックリンクがあります（変換しません）: ${relPath}`);
    if (!stat.isDirectory() && !stat.isFile()) throw new Error(`入力ワールドに通常ファイルでない項目があります（変換しません）: ${relPath}`);
    visit(path, relPath, stat.isDirectory());
    if (stat.isDirectory()) walk(path, visit, relPath);
  }
}

function checkedRoot(root: string): void {
  // 指定されたワールドのディレクトリ自体は利用者の指定なので辿る。中身のリンクは辿らない。
  if (!statSync(root).isDirectory()) throw new Error(`入力ワールドがディレクトリではありません: ${root}`);
}

/** 入力ワールドの中にシンボリックリンクや特殊ファイルがあればエラーにする。何も書かない。 */
export function assertPlainWorldTree(root: string): void {
  checkedRoot(root);
  walk(root, () => {});
}

/**
 * 入力ワールドを destination（未作成）に複製する。シンボリックリンク・特殊ファイルを見つけたら途中で止めてエラーにする。
 * 途中まで作った destination の片付けは呼び出し側が持つ作業ディレクトリごと行う。
 */
export function copyWorldTree(source: string, destination: string): void {
  checkedRoot(source);
  mkdirSync(destination);
  walk(source, (path, rel, directory) => {
    const target = join(destination, rel);
    if (directory) { mkdirSync(target); return; }
    // 検査と読み込みの間にリンクへ差し替えられても辿らない（O_NOFOLLOW がない環境では検査のみ）。
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      if (!fstatSync(fd).isFile()) throw new Error(`入力ワールドに通常ファイルでない項目があります（変換しません）: ${rel}`);
      writeFileSync(target, readFileSync(fd), { flag: "wx" });
    } finally { closeSync(fd); }
  });
}
