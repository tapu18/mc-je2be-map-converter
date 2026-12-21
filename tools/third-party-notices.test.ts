import { existsSync, readdirSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { fileURLToPath } from "node:url";
import { build, type BuildOptions } from "esbuild";
import { describe, expect, it } from "vitest";
import { GEYSER_SOURCE } from "../packages/converter/src/geyser-source.ts";

const path = (name: string): string => fileURLToPath(new URL(`../${name}`, import.meta.url));
const read = (name: string): string => readFileSync(path(name), "utf8");
const notices = read("THIRD_PARTY_NOTICES.md");
const unique = (pattern: RegExp): string[] => [...new Set([...notices.matchAll(pattern)].map(match => match[1]!))];
const { dependencies: converterDependencies } = JSON.parse(read("packages/converter/package.json")) as { dependencies: Record<string, string> };
const external = (names: string[]): string[] => names.filter(name => !name.startsWith("@je2be/")).sort();

/** The license and the copyright notice in an installed package. Without a notice, the package author. */
function packageLicense(name: string): { license: string; copyright: string } {
  const { license, author } = JSON.parse(read(`node_modules/${name}/package.json`)) as { license: string; author?: string };
  for (const file of ["LICENSE", "LICENSE.md", "LICENSE.txt", "index.d.ts"].map(file => `node_modules/${name}/${file}`)) {
    const notice = existsSync(path(file)) && /^\s*(Copyright \(c\) .+)$/im.exec(read(file));
    if (notice) return { license, copyright: notice[1]!.trim() };
  }
  if (typeof author !== "string") throw new Error(`${name} has neither a copyright notice nor an author`);
  return { license, copyright: `${author} (package author; the package has no copyright line)` };
}

/** Packages that the source loads at run time. Type-only imports are erased. Fails on a specifier that is not a literal. */
async function usedPackages(input: Pick<BuildOptions, "entryPoints" | "stdin">): Promise<string[]> {
  const specifiers = new Set<string>();
  const { outputFiles } = await build({
    ...input, bundle: true, format: "esm", platform: "node", target: "esnext", write: false, outdir: "unused", logLevel: "silent",
    // Node の型除去と同じく、型だけを取り込む import { type A } も実行時の読み込みとして残す。
    tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } },
    plugins: [{
      name: "collect",
      setup: ({ onResolve }) => onResolve({ filter: /.*/ }, args => {
        if (args.kind === "entry-point") return undefined;
        specifiers.add(args.path);
        return { path: args.path, external: true };
      }),
    }],
  });
  // createRequire の require は esbuild が追わないので、コメントと型を除いた出力から読む（名前は require2 などに変わる）。
  for (const { text } of outputFiles!) {
    for (const [call, literal] of text.matchAll(/(?<![\w$.])(?:(?:__)?require\d*(?:\.resolve)?|import(?:\.meta\.resolve)?)\((?:"([^"]+)"\))?/g)) {
      if (!literal) throw new Error(`cannot read the package name in ${call}`);
      specifiers.add(literal);
    }
    for (const [call] of text.matchAll(/(?<!(?:const|var|let) require\d* = )(?<![\w$])createRequire\(/g)) throw new Error(`cannot read the package name after ${call}`);
    if (/createRequire\([^)]*\)\s*[.(]/.test(text)) throw new Error("cannot read the package name after createRequire()");
  }
  return [...new Set([...specifiers].filter(name => !/^[./#]/.test(name) && !isBuiltin(name))
    .map(name => name.split("/").slice(0, name.startsWith("@") ? 2 : 1).join("/")))].sort();
}

describe("THIRD_PARTY_NOTICES.md (#670)", () => {
  it("names only the pinned Geyser revision", () => {
    expect(notices).toContain(`source revision is \`${GEYSER_SOURCE.revision}\``);
    expect(notices).toContain(`${GEYSER_SOURCE.repository}/blob/${GEYSER_SOURCE.revision}/LICENSE`);
    expect(unique(/\b([0-9a-f]{40})\b/g)).toEqual([GEYSER_SOURCE.revision]);
  });

  it("names only the pinned Chunker version", () => {
    const { chunker } = JSON.parse(read("tools/servers.json")) as { chunker: { version: string } };
    expect(unique(/\[Chunker\]\([^)]*\) (\S+)/g)).toEqual([chunker.version]);
    expect(unique(/HiveGamesOSS\/Chunker\/(?:releases\/tag|blob)\/([^/)]+)/g)).toEqual([chunker.version]);
  });

  it("lists every direct runtime dependency of the converter with its copyright notice", () => {
    const listed = unique(/^\| `([^`]+)` \|/gm);
    expect(listed.sort()).toEqual(external(Object.keys(converterDependencies)));
    const licenses = new Map(listed.map(name => [name, packageLicense(name)]));
    for (const [name, { license, copyright }] of licenses) expect(notices).toContain(`| \`${name}\` | ${license} | ${copyright} | [`);

    // MIT は本文の適用先に、それ以外は許諾表示と本文の参照に載せる。新しい種別は許諾の条件を読んでから足す。
    const mitText = /^This text applies to Chunker, ([^]*?), each\s+under/m.exec(notices)![1]!;
    const named = (text: string): string[] => [...text.matchAll(/`([^`]+)`/g)].map(match => match[1]!).sort();
    const licensed = (id: string): string[] => listed.filter(name => licenses.get(name)!.license === id).sort();
    expect(named(mitText)).toEqual(licensed("MIT"));
    for (const name of licensed("Apache-2.0")) {
      expect(notices).toContain(`\`${name}\` is licensed under the Apache License, Version 2.0.`);
      expect(notices).toContain("<https://www.apache.org/licenses/LICENSE-2.0>");
      for (const file of ["LICENSE", "NOTICE.txt"].filter(file => existsSync(path(`node_modules/${name}/${file}`)))) {
        expect(notices).toContain(`\`node_modules/${name}/${file}\``);
      }
    }
    expect([...licensed("MIT"), ...licensed("Apache-2.0")].sort()).toEqual(listed);
  });
});

describe("packages/converter dependencies (#1172)", () => {
  it("declare every package that the converter source uses, and nothing else", async () => {
    const sources = readdirSync(path("packages/converter/src"), { recursive: true, encoding: "utf8" })
      .filter(name => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .map(name => path(`packages/converter/src/${name}`));
    expect(await usedPackages({ entryPoints: sources })).toEqual(Object.keys(converterDependencies).sort());
  });

  it.each(["package.json", "packages/runtime-host/package.json"])("use the same versions as %s", file => {
    const { dependencies = {}, devDependencies = {} } = JSON.parse(read(file)) as Partial<Record<"dependencies" | "devDependencies", Record<string, string>>>;
    const shared = Object.entries({ ...devDependencies, ...dependencies }).filter(([name]) => name in converterDependencies);
    expect(shared.length).toBeGreaterThan(0);
    expect(converterDependencies).toMatchObject(Object.fromEntries(shared));
  });

  it.each<[string, string[]]>([
    [`import a from "a/sub"; import "@b/c/d"; export * from "e"; import { type F } from "f"; a();`, ["@b/c", "a", "e", "f"]],
    [`await import("a"); import.meta.resolve("b/c");`, ["a", "b"]],
    [`const require = createRequire(import.meta.url); require("a"); require.resolve('@b/c/package.json');`, ["@b/c", "a"]],
    [`import type { A } from "a"; import "node:fs"; import "fs"; import "./b.ts"; // require("c")\nconst text = 'import "d"';`, []],
  ])("are read from %s", async (contents, expected) => {
    expect(await usedPackages({ stdin: { contents, loader: "ts" } })).toEqual(expected);
  });

  it.each(["require.resolve(`${name}/package.json`)", "require(name)", "import(name)", "import.meta.resolve(name)", "const load = createRequire(import.meta.url)", "createRequire(import.meta.url).resolve('a')"])(
    "reject %s, whose package cannot be read", async contents => {
      await expect(usedPackages({ stdin: { contents, loader: "ts" } })).rejects.toThrow("cannot read the package name");
    });
});
