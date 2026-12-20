// 交換への書き直しを、`convert --rewrites` が読むディレクトリに書く（形式は docs/design.md 5.12）。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { craftFunction, craftLines, craftScript, type CraftNames, type CraftRecipe } from "./craft-functions.ts";

export interface CraftBundle {
  /** 元の Java ワールド（読むだけ） */
  world: string;
  /** 展開済みのデータパックの名前 */
  pack: string;
  names: CraftNames;
  recipes: readonly CraftRecipe[];
  foods: readonly { item: string; name: string }[];
  /** 解放・剥奪をタグに替えた関数の、書き直した後の本文 */
  functions: Readonly<Record<string, string>>;
  /** 無効化するレシピの JSON */
  definitions: readonly string[];
  /** 書き直す前の変換レポートの警告 */
  warnings: readonly { severity: string; code: string; where: string }[];
  differences: readonly string[];
  verification: { scenario: string; runs: number; converter: string };
}

const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const jsonHash = (value: unknown) => sha256(JSON.stringify(value));

export function writeCraftBundle(out: string, bundle: CraftBundle): void {
  const { world, pack, names, recipes } = bundle;
  const write = (path: string, body: string) => { mkdirSync(dirname(join(out, path)), { recursive: true }); writeFileSync(join(out, path), body); };
  const original = (path: string) => { const file = join(world, "datapacks", pack, path); return existsSync(file) ? sha256(readFileSync(file)) : null; };
  const functions = { ...bundle.functions, ...Object.fromEntries(recipes.map(recipe => [craftFunction(names, recipe.id), craftLines(names, recipe).join("\n") + "\n"])) };
  const files = Object.entries(functions).map(([id, body]) => {
    const [namespace, name] = id.split(":"), relative = `data/${namespace}/function/${name}.mcfunction`, path = `packs/${pack}/${relative}`;
    write(path, body);
    return { path, originalSha256: original(relative), sha256: sha256(body) };
  });
  const removed = bundle.definitions.map(path => ({ path: `packs/${pack}/${path}`, originalSha256: original(path), sha256: null }));
  const code = craftScript(names, recipes, bundle.foods), script = { path: "bedrock/craft-list.ts", sha256: sha256(code) };
  write(script.path, code);
  const rows = (list: readonly { path: string; originalSha256: string | null; sha256: string | null }[]) => list.map(f => [f.path, f.originalSha256, f.sha256]);
  const ids = Object.keys(functions);
  const digests = [
    jsonHash(["function", pack, ids, rows(files)]),
    jsonHash(["definition", pack, rows(removed)]),
    jsonHash(["bedrock", null, [], [], script.path, script.sha256]),
  ];
  const touched = [...files, ...removed].map(({ path }) => path.replace(`packs/${pack}/`, `${pack} `));
  const warnings = bundle.warnings.filter(({ severity, where }) => severity === "action" && touched.some(site => where === site || where.startsWith(`${site}:`)))
    .map(({ code, where }) => ({ code, where }));
  write("rewrites.json", JSON.stringify({ schemaVersion: 1, rewrites: [{
    id: "craft-list", status: "adopted", summary: "独自クラフトを、覚えたレシピの一覧から選ぶ材料との交換にした", differences: bundle.differences, warnings,
    target: { kind: "composite", targets: [
      { kind: "function", pack, functions: ids }, { kind: "definition", pack, paths: bundle.definitions }, { kind: "bedrock", functions: [], script: script.path },
    ] },
    parts: [{ files }, { files: removed }, { files: [], script }],
    verification: { ...bundle.verification, failedBefore: true, java: "reference", bedrock: "passed", sha256: jsonHash(["composite", digests]) },
  }] }, null, 2) + "\n");
}
