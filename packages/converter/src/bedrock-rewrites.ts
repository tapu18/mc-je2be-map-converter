// Tier3 の BE 側の実装（#1152、design.md 5.12）の検査とコンパイル。書き直しの TypeScript は変換器の中では実行しない。
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

/** A checked Bedrock implementation and the functions it replaces or adds. */
export interface BedrockRewrite { id: string; functions: string[]; /** The compiled module. */ code: string }

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../../../", import.meta.url));
/** The modules of the pinned stable Script API that the output pack depends on, and their packages. Literal names let tools/third-party-notices.test.ts check them. */
const packages = {
  "@minecraft/server": dirname(require.resolve("@minecraft/server/package.json")),
  "@minecraft/server-ui": dirname(require.resolve("@minecraft/server-ui/package.json")),
};
const modules = Object.keys(packages);
const message = (error: unknown): string => {
  const { stdout, message } = error as { stdout?: unknown; message?: string };
  return (String(stdout ?? "").trim() || message || String(error)).split("\n").slice(0, 5).join(" / ");
};

/** Check the types, including that every function has an implementation, against the pinned Script API. */
function typecheck(source: string, functions: readonly string[]): void {
  const work = mkdtempSync(join(tmpdir(), "je2be-rewrite-"));
  try {
    writeFileSync(join(work, "rewrite.ts"), source);
    writeFileSync(join(work, "check.ts"), `import type { Rewrite, RewriteFunction } from "silkport";\nimport rewrite from "./rewrite.ts";\n`
      + "export const checked: Rewrite = rewrite;\n"
      + (functions.length ? `export const implemented: Record<${functions.map(id => JSON.stringify(id)).join(" | ")}, RewriteFunction> = rewrite.functions;\n` : ""));
    writeFileSync(join(work, "tsconfig.json"), JSON.stringify({
      compilerOptions: {
        target: "ES2022", module: "ES2022", moduleResolution: "bundler", lib: ["ES2022"], types: [], strict: true, noEmit: true, skipLibCheck: true, allowImportingTsExtensions: true,
        paths: {
          silkport: [join(root, "packages/runtime-host/src/rewrite-api.ts")],
          ...Object.fromEntries(Object.entries(packages).map(([name, path]) => [name, [path]])),
        },
      },
      files: ["check.ts", join(root, "packages/runtime-host/src/env.d.ts")],
    }));
    execFileSync(process.execPath, [join(dirname(require.resolve("typescript/package.json")), "bin/tsc"), "-p", work, "--pretty", "false"], { encoding: "utf8", stdio: "pipe", timeout: 120_000 });
  } catch (error) {
    throw new Error(`BE 側の実装の型検査に失敗しました: ${message(error).replaceAll(work, "")}`);
  } finally { rmSync(work, { recursive: true, force: true }); }
}

/** Check and compile one implementation. It may import only the stable Script API, and types from `silkport`. */
export function compileBedrockRewrite(source: string, functions: readonly string[]): string {
  let result;
  try {
    result = buildSync({
      stdin: { contents: source, loader: "ts", sourcefile: "rewrite.ts" }, bundle: true, format: "esm", platform: "neutral", target: "es2022",
      write: false, metafile: true, external: modules, logLevel: "silent", tsconfigRaw: {},
    });
  } catch (error) {
    throw new Error(`BE 側の実装をコンパイルできません（import できるのは ${modules.join("・")} と、型だけの silkport）: ${message(error)}`);
  }
  const imports = Object.values(result.metafile.outputs).flatMap(output => output.imports);
  if (imports.some(({ path, kind }) => kind !== "import-statement" || !modules.includes(path))) throw new Error("BE 側の実装に動的な import があります");
  typecheck(source, functions);
  return result.outputFiles[0]!.text;
}
