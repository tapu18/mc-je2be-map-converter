import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import AdmZip from "adm-zip";
import { expect, it } from "vitest";

const overlays = { entries: [{ directory: "old", formats: 26 }, { directory: "older", formats: [18, 26] }, { directory: "new", formats: { min_inclusive: 48, max_inclusive: 48 } }] };
const pack: Record<string, string> = {
  "pack.mcmeta": JSON.stringify({ pack: { pack_format: 48, supported_formats: [26, 48] }, overlays }),
  "data/demo/functions/base.mcfunction": "say base legacy",
  "data/demo/function/base.mcfunction": "say base current",
  "data/demo/functions/shared.mcfunction": "say replaced",
  "old/data/demo/functions/shared.mcfunction": "say old",
  "older/data/demo/functions/shared.mcfunction": "say later entry wins\n$say $(x)",
  "old/data/demo/functions/only.mcfunction": "say only old",
  "old/data/demo/function/unread.mcfunction": "say unread name",
  "old/data/demo/functions/.mcfunction": "say empty name",
  "new/data/demo/function/shared.mcfunction": "say new",
  "unlisted/data/demo/functions/a.mcfunction": "say unlisted",
  "notes/a.mcfunction": "say outside data",
  "data/demo/advancements/a.json": '"replaced"',
  "old/data/demo/advancements/a.json": '"old"',
  "old/data/demo/predicates/p.json": '"old predicate"',
  "old/data/demo/advancement/a.json": '"unread name"',
  "new/data/demo/advancement/a.json": '"new"',
};

/** Uncompressed NBT of `{Data: {DataVersion}}`. */
function levelDat(dataVersion: number): Buffer {
  const name = (tag: number, text: string) => Buffer.concat([Buffer.from([tag, 0, text.length]), Buffer.from(text)]);
  const value = Buffer.alloc(4);
  value.writeInt32BE(dataVersion);
  return gzipSync(Buffer.concat([name(10, ""), name(10, "Data"), name(3, "DataVersion"), value, Buffer.from([0, 0])]));
}
function zipOf(files: Record<string, string | Buffer>): Buffer {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) zip.addFile(name, Buffer.from(content as string));
  return zip.toBuffer();
}
const inFolder = (folder: string) => Object.fromEntries(Object.entries(pack).map(([name, content]) => [folder + name, content]));

function dump(files: Record<string, string | Buffer>) {
  const dir = mkdtempSync(join(tmpdir(), "select-pack-files-"));
  try {
    const archive = join(dir, "map.zip"), definitions = join(dir, "definitions.jsonl");
    new AdmZip(zipOf(files)).writeZip(archive);
    const out = execFileSync("python3", ["-I", "scripts/dump_commands.py", archive, "--definitions", definitions], { encoding: "utf8" });
    const rows = (text: string) => text.split("\n").filter(Boolean).map(line => JSON.parse(line) as { source: string; cmd?: string; definition?: unknown });
    return {
      commands: rows(out).map(row => row.cmd).sort(),
      definitions: rows(readFileSync(definitions, "utf8")).map(row => `${row.source}: ${String(row.definition)}`).sort(),
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const legacy = {
  commands: ["$say $(x)", "say base legacy", "say empty name", "say later entry wins", "say only old"],
  definitions: ["advancement: old", "predicate: old predicate"],
};
const current = { commands: ["say base current", "say new"], definitions: ["advancement: new"] };

it.each([[3700, legacy], [3955, current]])("counts only what a world of data version %i reads", (dataVersion, expected) => {
  expect(dump({ "world/level.dat": levelDat(dataVersion), ...inFolder("world/datapacks/demo/") })).toEqual(expected);
  expect(dump({ "level.dat": levelDat(dataVersion), "datapacks/demo.zip": zipOf(pack) })).toEqual(expected);
});
it("reads every pack of a world with one selector process", () => {
  const { commands } = dump({ "level.dat": levelDat(3700), ...inFolder("datapacks/one/"), ...inFolder("datapacks/two/"), "datapacks/three.zip": zipOf(pack) });
  expect(commands).toEqual([...legacy.commands, ...legacy.commands, ...legacy.commands].sort());
});
it("lays no overlay without a world version, and reads the directories the pack's range allows", () => {
  expect(dump(pack)).toEqual({ commands: ["say base current", "say base legacy", "say replaced"], definitions: ["advancement: replaced"] });
  expect(dump({ ...pack, "pack.mcmeta": JSON.stringify({ pack: { pack_format: 48 }, overlays }) })).toEqual({ commands: ["say base current"], definitions: [] });
});
it("keeps both directory names for a version outside the catalog", () => {
  expect(dump({ "level.dat": levelDat(1), ...inFolder("datapacks/demo/") }).commands).toEqual(["say base current", "say base legacy", "say replaced"]);
});
it("counts the same lines in the other usage surveys", () => {
  const dir = mkdtempSync(join(tmpdir(), "select-pack-files-"));
  try {
    const archive = join(dir, "map.zip");
    new AdmZip(zipOf({ "level.dat": levelDat(3700), ...inFolder("datapacks/one/"), "datapacks/two.zip": zipOf(pack) })).writeZip(archive);
    writeFileSync(join(dir, "commands.json"), JSON.stringify({ children: { say: { type: "literal" } } }));
    writeFileSync(join(dir, "registries.json"), "{}");
    const run = (...args: string[]) => execFileSync("python3", ["-I", ...args], { encoding: "utf8" });
    const lines = legacy.commands.length * 2;
    expect(JSON.parse(run("scripts/command_patterns.py", "--reports", dir, archive))).toMatchObject({ maps: 1, functionLines: lines });
    expect(run("scripts/datapack_features.py", archive)).toContain(`実行行=${lines} `);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
