import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { readPackFormatRange } from "../packages/core/src/command/pack-format.ts";

const maxMinor = 2147483647;
const cases: [Record<string, unknown>, unknown][] = [
  [{ min_format: [107, 1], max_format: 107 }, { min: [107, 1], max: [107, maxMinor] }],
  [{ pack_format: 121, min_format: [107, 1], max_format: [999] }, { min: [107, 1], max: [999, maxMinor] }],
  [{ min_format: [107, 1], max_format: [107] }, { min: [107, 1], max: [107, maxMinor] }],
  [{ min_format: [107, maxMinor], max_format: 107 }, { min: [107, maxMinor], max: [107, maxMinor] }],
  [{ min_format: [121], max_format: [121, 0] }, { min: [121, 0], max: [121, 0] }],
  [{ min_format: 121, max_format: [121, 2] }, { min: [121, 0], max: [121, 2] }],
  [{ min_format: [107, 1], max_format: [107, 0] }, undefined],
  [{ min_format: 108, max_format: 107 }, undefined],
  [{ min_format: [], max_format: 121 }, undefined],
  [{ min_format: 107, max_format: [] }, undefined],
  [{ min_format: 107, max_format: [121, 0, 1] }, undefined],
  [{ min_format: 107, max_format: [121, -1] }, undefined],
  [{ min_format: 107, max_format: [121, 0.5] }, undefined],
  [{ min_format: true, max_format: 121 }, undefined],
  [{ min_format: 107 }, undefined],
  [{ max_format: 121 }, undefined],
  [{ pack_format: 41 }, { min: [41, 0], max: [41, 0] }],
  [{ supported_formats: [41, 71] }, { min: [41, 0], max: [71, 0] }],
  [{ supported_formats: { min_inclusive: 41, max_inclusive: 71 } }, { min: [41, 0], max: [71, 0] }],
];
it.each(cases)("reads pack range %j", (pack, expected) => {
  expect(readPackFormatRange({ pack })).toEqual(expected);
});
it("keeps the Python corpus reader aligned with the TypeScript reader", () => {
  const program = `
import io, json, sys, zipfile
sys.path.insert(0, "scripts")
from dump_commands import pack_format
out = []
for pack in json.load(sys.stdin):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("pack.mcmeta", json.dumps({"pack": pack}))
    with zipfile.ZipFile(buf) as z:
        out.append(pack_format(z, ""))
print(json.dumps(out))
`;
  const actual = execFileSync("python3", ["-I", "-c", program], {
    input: JSON.stringify(cases.map(([pack]) => pack)), encoding: "utf8",
  });
  expect(JSON.parse(actual)).toEqual(cases.map(([, expected]) => expected ?? null));
});
