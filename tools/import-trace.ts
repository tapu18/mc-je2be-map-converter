// 実行時に読むリポジトリ内のファイルを、import をたどって集める（#1331）。
// 名前で import したものは、再エクスポート（index.ts など）を経由せず、宣言しているファイルまで解決する。
// 宣言のあるファイルに着いたら、そのファイルの import をすべてたどる。型だけの import は実行に関わらないので省く。
// TypeScript 7 の API は unstable のため、このリポジトリの書き方（ESM の静的 import と型除去）に絞って読む。
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

type Import = { specifier: string; names: string[] | "*" };

const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

/** 型だけでない import の一覧。names は名前付きで読む名前、"*" はモジュール全体（名前空間・副作用・動的 import） */
export function parseImports(source: string): Import[] {
  const text = stripComments(source);
  const out: Import[] = [];
  for (const [, clause, specifier] of text.matchAll(/(?:^|[;\n])\s*import\s+(?!type\s)([^;]*?)\s+from\s+["']([^"']+)["']/g)) {
    const names: string[] = [];
    let whole = false;
    const named = /\{([^}]*)\}/.exec(clause!);
    const rest = clause!.replace(/\{[^}]*\}/, "").split(",").map((part) => part.trim()).filter(Boolean);
    for (const part of rest) {
      if (part.startsWith("*")) whole = true;
      else names.push("default");
    }
    for (const item of named?.[1]!.split(",").map((part) => part.trim()).filter(Boolean) ?? []) {
      if (/^type\s/.test(item)) continue;
      names.push(item.split(/\s+as\s+/)[0]!.trim());
    }
    if (whole) out.push({ specifier: specifier!, names: "*" });
    else if (names.length) out.push({ specifier: specifier!, names });
  }
  for (const [, specifier] of text.matchAll(/(?:^|[;\n])\s*import\s+["']([^"']+)["']/g)) out.push({ specifier: specifier!, names: "*" });
  for (const [, specifier] of text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) out.push({ specifier: specifier!, names: "*" });
  return out;
}

/** リポジトリ内のファイルへ解決する。node: や外部パッケージは undefined（版の変更は package-lock.json で拾う） */
export function resolveSpecifier(from: string, specifier: string, root: string): string | undefined {
  if (specifier.startsWith(".")) {
    const path = normalize(join(dirname(from), specifier));
    if (!existsSync(join(root, path))) throw new Error(`${from}: cannot resolve ${specifier}`);
    return path;
  }
  const match = /^@je2be\/([^/]+)(\/.+)?$/.exec(specifier);
  if (!match) return undefined;
  const manifest = JSON.parse(readFileSync(join(root, "packages", match[1]!, "package.json"), "utf8")) as { exports: Record<string, string> };
  const target = manifest.exports[`.${match[2] ?? ""}`];
  if (!target) throw new Error(`${from}: cannot resolve ${specifier}`);
  return normalize(join("packages", match[1]!, target));
}

/** name を宣言しているファイル。再エクスポートをたどる */
function declaringFile(file: string, name: string, root: string, seen = new Set<string>()): string | undefined {
  const key = `${file}\0${name}`;
  if (seen.has(key)) return undefined;
  seen.add(key);
  const text = stripComments(readFileSync(join(root, file), "utf8"));
  const local = name === "default"
    ? /(?:^|\n)\s*export\s+default\b/.test(text)
    : new RegExp(`(?:^|\\n)\\s*export\\s+(?:declare\\s+)?(?:async\\s+)?(?:function\\*?|const|let|var|class|abstract\\s+class|type|interface)\\s+${name}\\b`).test(text)
      // export const a = 1, b = 2 や分割代入
      || new RegExp(`(?:^|\\n)\\s*export\\s+(?:const|let|var)\\s+[^;]*?[\\s,{]${name}\\s*[=:,}]`).test(text);
  if (local) return file;
  for (const [, list, specifier] of text.matchAll(/(?:^|\n)\s*export\s+(?:type\s+)?\{([^}]*)\}(?:\s+from\s+["']([^"']+)["'])?/g)) {
    for (const item of list!.split(",").map((part) => part.trim().replace(/^type\s+/, "")).filter(Boolean)) {
      const [original, alias = original] = item.split(/\s+as\s+/).map((part) => part.trim());
      if (alias !== name) continue;
      if (!specifier) return file;
      const target = resolveSpecifier(file, specifier, root);
      return target && declaringFile(target, original!, root, seen);
    }
  }
  for (const [, specifier] of text.matchAll(/(?:^|\n)\s*export\s+\*\s+from\s+["']([^"']+)["']/g)) {
    const target = resolveSpecifier(file, specifier!, root);
    const found = target && declaringFile(target, name, root, seen);
    if (found) return found;
  }
  return undefined;
}

/** モジュール全体を読むときのファイル。再エクスポート先も含める */
function moduleFiles(file: string, root: string, seen = new Set<string>()): string[] {
  if (seen.has(file)) return [];
  seen.add(file);
  if (!/\.[cm]?[jt]s$/.test(file)) return [file];
  const text = stripComments(readFileSync(join(root, file), "utf8"));
  const targets = [...text.matchAll(/(?:^|\n)\s*export\s+(?!type\s)(?:\*|\{[^}]*\})\s+from\s+["']([^"']+)["']/g)]
    .flatMap(([, specifier]) => resolveSpecifier(file, specifier!, root) ?? []);
  return [file, ...targets.flatMap((target) => moduleFiles(target, root, seen))];
}

/** roots（リポジトリからの相対パス）から実行時に読むファイルの集合 */
export function traceImports(roots: string[], root: string): Set<string> {
  const files = new Set<string>();
  const queue = [...roots];
  while (queue.length) {
    const file = queue.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    if (!/\.[cm]?[jt]s$/.test(file)) continue; // JSON などのデータ
    for (const { specifier, names } of parseImports(readFileSync(join(root, file), "utf8"))) {
      const target = resolveSpecifier(file, specifier, root);
      if (!target) continue;
      if (names === "*" || !/\.[cm]?[jt]s$/.test(target)) {
        queue.push(...moduleFiles(target, root));
        continue;
      }
      for (const name of names) {
        const declared = declaringFile(target, name, root);
        if (!declared) throw new Error(`${file}: cannot find ${name} in ${specifier}`);
        queue.push(declared);
      }
    }
  }
  return files;
}
