import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { runtimeHostBundleProblem, runtimeHostPaths, writeRuntimeHostStamp } from "./runtime-host-bundle.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** 仮のリポジトリにソース2件と、それから作った main.js・記録を置く。 */
const built = () => {
  const root = mkdtempSync(join(tmpdir(), "je2be-runtime-stamp-")); dirs.push(root);
  const paths = runtimeHostPaths(root);
  const inputs = { "packages/core/src/a.ts": "export const a = 1;\n", "packages/runtime-host/src/main.ts": "import { a } from '../../core/src/a.ts';\n" };
  for (const [name, text] of Object.entries(inputs)) { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), text); }
  mkdirSync(dirname(paths.bundle), { recursive: true });
  const bundle = new TextEncoder().encode("const a = 1;\n");
  writeFileSync(paths.bundle, bundle);
  writeRuntimeHostStamp(paths, bundle, Object.keys(inputs));
  return { root, paths };
};

it("今のソースから作った main.js なら通す", () => {
  expect(runtimeHostBundleProblem(built().paths)).toBeUndefined();
});

it.each(["packages/core/src/a.ts", "packages/runtime-host/src/main.ts"])("ビルド後に %s が変われば、そのファイルと再ビルドを示す", name => {
  const { root, paths } = built();
  writeFileSync(join(root, name), "// updated\n");
  expect(runtimeHostBundleProblem(paths)).toMatch(new RegExp(`変わったソース: ${name.replace(/[./]/g, "\\$&")}）.*再び npm run build:runtime-host`));
});

it("ビルド後に消えた入力も変更として扱う", () => {
  const { root, paths } = built();
  rmSync(join(root, "packages/core/src/a.ts"));
  expect(runtimeHostBundleProblem(paths)).toContain("packages/core/src/a.ts");
});

it("記録のない（記録を書く前の版で作った）main.js、記録と違う main.js を拒む", () => {
  const { paths } = built();
  writeFileSync(paths.bundle, "const a = 2;\n");
  expect(runtimeHostBundleProblem(paths)).toMatch(/main\.js がビルドの記録と一致しない.*npm run build:runtime-host/);
  rmSync(paths.stamp);
  expect(runtimeHostBundleProblem(paths)).toMatch(/main\.inputs\.json がない.*再び npm run build:runtime-host/);
  writeFileSync(paths.stamp, "{");
  expect(runtimeHostBundleProblem(paths)).toMatch(/読めない/);
});

it("main.js がなければ未ビルドと案内する", () => {
  const { paths } = built();
  rmSync(paths.bundle);
  expect(runtimeHostBundleProblem(paths)).toMatch(/未ビルド.*npm run build:runtime-host/);
});
