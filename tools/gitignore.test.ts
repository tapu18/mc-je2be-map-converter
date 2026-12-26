// 作品に由来する生成物を git に入れない守り（docs/world-permissions.md の運用 4、#1634）。
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, it } from "vitest";
import { checkedOutputPaths, defaultOutputPath } from "../packages/converter/src/convert-output.ts";
import { repoRoot } from "../packages/bridge/src/paths.ts";

/** 渡したパスのうち、リポジトリの中に置いても除外されないもの。 */
function notIgnored(paths: string[]): string[] {
  const { status, stdout, stderr } = spawnSync("git", ["check-ignore", "--no-index", "-z", "--stdin"], { cwd: repoRoot, encoding: "utf8", input: paths.join("\0") });
  if (status !== 0 && status !== 1) throw new Error(stderr);
  const ignored = new Set(stdout.split("\0"));
  return paths.filter((path) => !ignored.has(path));
}

it("convert:world の既定の出力とレポートを除外する", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-gitignore-"));
  try {
    const world = join(dir, "作品 v1.0"), zip = join(dir, "map.zip");
    mkdirSync(world);
    writeFileSync(zip, "");
    const names = [world, zip].flatMap((input) => {
      const { target, reportPath, markdownPath } = checkedOutputPaths(input, defaultOutputPath(input));
      return [target, reportPath, markdownPath].map((path) => basename(path));
    });
    expect(names).toContain("map.mcworld.report.md");
    expect(notIgnored(names.flatMap((name) => [name, `out/${name}`]))).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("ディレクトリへの出力と、展開したワールドを除外する", () => {
  expect(notIgnored([
    "out.report.json", "out.report.md", ".je2be-output-AbC123/java/pack.mcmeta", "pack.mcpack", "map.zip",
    ...["level.dat", "levelname.txt", "db/CURRENT", "world_behavior_packs.json", "world_resource_packs.json", "LICENSE.geyser.txt", "NOTICE.geyser.txt",
      "THIRD_PARTY_NOTICES.md", "behavior_packs/je2be_init/scripts/data.js", "resource_packs/je2be_mannequin/manifest.json"].map((path) => `out/${path}`),
    ...["level.dat", "level.dat_old", "session.lock", "icon.png", "region/r.0.0.mca", "data/map_0.dat", "datapacks/a/data/a/function/b.mcfunction",
      "stats/00000000-0000-0000-0000-000000000000.json", "generated/minecraft/structures/a.nbt"].map((path) => `java/${path}`),
  ])).toEqual([]);
});

it("追跡中のファイルは除外の対象に当たらない（生成物を追跡せず、既存のファイルも隠さない）", () => {
  expect(execFileSync("git", ["ls-files", "-ci", "--exclude-standard"], { cwd: repoRoot, encoding: "utf8" })).toBe("");
});
