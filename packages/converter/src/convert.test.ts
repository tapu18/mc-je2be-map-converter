import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { nbt, readBedrockLevelDat, writeBedrockLevelDat } from "@je2be/core";
import { configureOutputWorld, SCRIPT_API_VERSION, selectScores, writeInitPack } from "./convert.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "je2be-convert-test-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("selectScores", () => {
  it("エンティティ（UUID）のスコアは除き、理由を残す", () => {
    const { objectives, skipped } = selectScores([
      { objective: "t", scores: [{ participant: "#a", score: 1 }, { participant: "0b6d4e7a-1f2c-4d3e-9a8b-7c6d5e4f3a2b", score: 2 }] },
    ]);
    expect(objectives).toEqual([{ objective: "t", scores: [{ participant: "#a", score: 1 }] }]);
    expect(skipped).toMatchObject([{ objective: "t", participant: "0b6d4e7a-1f2c-4d3e-9a8b-7c6d5e4f3a2b" }]);
  });
});

describe("初期化パック", () => {
  it("出力に必要な設定を付け、元の実験と無関係なワールド情報を保持する", () => {
    const dir = tmp();
    const file = join(dir, "level.dat");
    writeFileSync(file, writeBedrockLevelDat({ storageVersion: 10, root: { name: "", tag: nbt.compound({
      LevelName: nbt.string("fixture"), experiments: nbt.compound({ other_experiment: nbt.byte(1) }),
    }) } }));
    configureOutputWorld(dir);
    const level = readBedrockLevelDat(new Uint8Array(readFileSync(file)));
    expect(level.storageVersion).toBe(10);
    expect(level.root.tag.value.get("LevelName")).toEqual(nbt.string("fixture"));
    const exp = level.root.tag.value.get("experiments");
    expect(exp).toEqual(nbt.compound({other_experiment: nbt.byte(1)}));
    for (const key of ["cheatsEnabled", "commandsEnabled", "commandblocksenabled"]) expect(level.root.tag.value.get(key)).toEqual(nbt.byte(1));
  });
  it("スコアをデータとして出力する", () => {
    const w = tmp();
    const { objectives } = selectScores([
      { objective: "t", scores: [{ participant: "#a", score: -3 }] },
      { objective: "deaths", criterion: "deathCount", scores: [] },
    ]);
    writeInitPack(w, objectives);
    expect(readFileSync(join(w, "behavior_packs/je2be_init/scripts/data.js"), "utf8"))
      .toContain('export const objectives = [["t",[["#a",-3]]],["deaths",[],"deathCount"]];');
  });

  it("world_behavior_packs.json の既存の記載を残して足す。同じ内容なら同じ UUID になる", () => {
    const w = tmp();
    writeFileSync(join(w, "world_behavior_packs.json"), JSON.stringify([{ pack_id: "other", version: [1, 0, 0] }]));
    writeInitPack(w, []);
    writeInitPack(w, []);
    const refs = JSON.parse(readFileSync(join(w, "world_behavior_packs.json"), "utf8")) as { pack_id: string }[];
    expect(refs.map((r) => r.pack_id)[0]).toBe("other");
    expect(refs).toHaveLength(2);
    const manifest = JSON.parse(readFileSync(join(w, "behavior_packs", "je2be_init", "manifest.json"), "utf8")) as { header: { uuid: string } };
    expect(refs[1]?.pack_id).toBe(manifest.header.uuid);
  });

  it("生成した manifest が runtime-host と同じ安定版を要求する", () => {
    const world = tmp();
    writeInitPack(world, []);
    const manifest = JSON.parse(readFileSync(join(world, "behavior_packs/je2be_init/manifest.json"), "utf8"));
    const server = manifest.dependencies.find((d: {module_name: string}) => d.module_name === "@minecraft/server");
    const runtime = JSON.parse(readFileSync(join(root, "packages/runtime-host/package.json"), "utf8"));
    const workspace = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(server.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(server.version).toBe(SCRIPT_API_VERSION);
    expect(runtime.dependencies["@minecraft/server"]).toBe(server.version);
    expect(workspace.devDependencies["@minecraft/server"]).toBe(server.version);
  });
});
