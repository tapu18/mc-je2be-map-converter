// Diagnostics of the Bedrock implementation's type check do not show the temporary directory on any OS (#1174).
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { compileBedrockRewrite, withoutWorkPath } from "./bedrock-rewrites.ts";

it("removes the temporary directory with either separator", () => {
  const work = "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\je2be-rewrite-abc";
  const diagnostics = [
    "C:/Users/RUNNER~1/AppData/Local/Temp/je2be-rewrite-abc/check.ts(3,14): error TS2322",
    "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\je2be-rewrite-abc\\rewrite.ts(1,1): error TS1005",
    "c:/users/runner~1/appdata/local/temp/je2be-rewrite-abc/check.ts(4,1): error TS2741",
  ].join(" / ");
  expect(withoutWorkPath(diagnostics, work)).toBe("check.ts(3,14): error TS2322 / rewrite.ts(1,1): error TS1005 / check.ts(4,1): error TS2741");
  expect(withoutWorkPath("/tmp/je2be-rewrite-x/check.ts(1,2): error", "/tmp/je2be-rewrite-x")).toBe("check.ts(1,2): error");
  expect(withoutWorkPath("/tmp/je2be-rewrite-x.y/a", "/tmp/je2be-rewrite-x+y")).toBe("/tmp/je2be-rewrite-x.y/a");
});

it("reports a type error at the file name only", () => {
  const source = 'import type { Rewrite } from "silkport";\nexport default { functions: { "a:b"() { return "x"; } } } satisfies Rewrite;\n';
  let error: unknown;
  try { compileBedrockRewrite(source, ["a:b"]); } catch (caught) { error = caught; }
  const text = (error as Error).message;
  expect(text).toMatch(/型検査に失敗しました: (check|rewrite)\.ts\(\d+,\d+\): error TS/);
  expect(text).not.toContain("je2be-rewrite-");
  expect(text).not.toContain("..");
  expect(text).not.toContain(tmpdir());
}, 120_000);
