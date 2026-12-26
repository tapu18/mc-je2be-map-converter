import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { eventCriteria, nbt, readBedrockLevelDat, writeBedrockLevelDat, writeNbt, type NbtTag } from "@je2be/core";
import { collectWarnings, renderMarkdownReport } from "./convert-report.ts";
import { MIN_ENGINE_VERSION } from "./bedrock-target.ts";
import { convertWorld, SCRIPT_API_VERSION, selectScores, unsupportedObjectives } from "./convert.ts";
import { configureOutputWorld, RUNTIME_HOST_BUNDLE, writeInitPack } from "./init-pack-writer.ts";
import { stableUuid } from "./world-packs.ts";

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

describe("unsupportedObjectives (#855)", () => {
  it("未対応の判定基準と既定以外の描画の種類を拾う", () => {
    expect(unsupportedObjectives([
      { objective: "hp", criterion: "health", renderType: "hearts", scores: [] },
      { objective: "damage", criterion: "minecraft.custom:minecraft.damage_taken", scores: [] },
      { objective: "powder", criterion: "minecraft.mined:minecraft.red_concrete_powder", scores: [] },
      { objective: "bed", criterion: "minecraft.mined:minecraft.red_bed", scores: [] },
      { objective: "old", criterion: "minecraft.mined:minecraft.grass", scores: [] },
      { objective: "hearts", renderType: "hearts", scores: [] },
    ])).toEqual([
      { objective: "hp", kind: "criterion", value: "health" },
      { objective: "hp", kind: "render_type", value: "hearts" },
      { objective: "damage", kind: "criterion", value: "minecraft.custom:minecraft.damage_taken" },
      { objective: "bed", kind: "criterion", value: "minecraft.mined:minecraft.red_bed" },
      { objective: "old", kind: "criterion", value: "minecraft.mined:minecraft.grass" },
      { objective: "hearts", kind: "render_type", value: "hearts" },
    ]);
  });
  it("対応済みの判定基準では警告しない", () => {
    const criteria = [undefined, "dummy", "trigger", ...Object.values(eventCriteria)];
    expect(unsupportedObjectives(criteria.map((criterion, i) => ({ objective: `o${i}`, ...(criterion && { criterion }), scores: [] })))).toEqual([]);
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
    writeInitPack(w, {objectives});
    expect(readFileSync(join(w, "behavior_packs/je2be_init/scripts/data.js"), "utf8"))
      .toContain('export const objectives = [["t",[["#a",-3]]],["deaths",[],"deathCount"]];');
  });

  it("world_behavior_packs.json の既存の記載を残して足す。同じ内容なら同じ UUID になる", () => {
    const w = tmp();
    writeFileSync(join(w, "world_behavior_packs.json"), JSON.stringify([{ pack_id: "other", version: [1, 0, 0] }]));
    writeInitPack(w);
    writeInitPack(w);
    const refs = JSON.parse(readFileSync(join(w, "world_behavior_packs.json"), "utf8")) as { pack_id: string }[];
    expect(refs.map((r) => r.pack_id)[0]).toBe("other");
    expect(refs).toHaveLength(2);
    const manifest = JSON.parse(readFileSync(join(w, "behavior_packs", "je2be_init", "manifest.json"), "utf8")) as { header: { uuid: string } };
    expect(refs[1]?.pack_id).toBe(manifest.header.uuid);
  });

  it("UUID は材料を分けてハッシュしても、つないだ文字列のハッシュと同じになる（#784）", () => {
    const joined = (seed: string) => {
      const h = createHash("sha256").update(seed).digest("hex");
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
    };
    expect(stableUuid("pack:", "日本語😀", ":", "", ":[]")).toBe(joined("pack:日本語😀::[]"));
    const w = tmp(), storage = '[{"id":"a:b","chunks":["値"]}]';
    const datapacks = { schemaVersion: 1 as const, packs: [{ name: "パック", functions: {}, tags: { "a:t": { values: [] } } }] };
    writeInitPack(w, {datapacks, storageData: storage});
    const pack = join(w, "behavior_packs/je2be_init");
    const manifest = JSON.parse(readFileSync(join(pack, "manifest.json"), "utf8")) as { header: { uuid: string }; modules: { uuid: string }[] };
    const seed = `${readFileSync(RUNTIME_HOST_BUNDLE, "utf8")}${readFileSync(join(pack, "scripts/data.js"), "utf8")}:${JSON.stringify(datapacks)}:${storage}`;
    const mannequin = JSON.parse(readFileSync(join(w, "resource_packs/je2be_mannequin/manifest.json"), "utf8"));
    expect(manifest.header.uuid).toBe(joined(`pack:${seed}:${mannequin.header.uuid}`));
    expect(manifest.modules[0]!.uuid).toBe(joined(`module:${seed}`));
    expect(readFileSync(join(pack, "scripts/datapacks.js"), "utf8")).toBe(`export const datapacks = ${JSON.stringify(datapacks)};\n`);
  });

  it("生成した manifest が runtime-host と同じ安定版を要求する", () => {
    const world = tmp();
    writeInitPack(world);
    const manifest = JSON.parse(readFileSync(join(world, "behavior_packs/je2be_init/manifest.json"), "utf8"));
    const server = manifest.dependencies.find((d: {module_name: string}) => d.module_name === "@minecraft/server");
    const runtime = JSON.parse(readFileSync(join(root, "packages/runtime-host/package.json"), "utf8"));
    const workspace = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(server.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(server.version).toBe(SCRIPT_API_VERSION);
    expect(runtime.dependencies["@minecraft/server"]).toBe(server.version);
    expect(workspace.devDependencies["@minecraft/server"]).toBe(server.version);
    const ui = manifest.dependencies.find((d: {module_name: string}) => d.module_name === "@minecraft/server-ui");
    expect(ui.version).toBe(runtime.dependencies["@minecraft/server-ui"]);
    expect(manifest.header.min_engine_version).toEqual(MIN_ENGINE_VERSION);
  });
});

/** DataVersion なし・パックなしの最小の Java ワールド。 */
function minimalJavaWorld(dir: string): string {
  const world = join(dir, "java");
  mkdirSync(join(world, "datapacks", "pack"), { recursive: true });
  const list: NbtTag = { type: "list", elementType: "string", value: [] };
  const packs: NbtTag = { type: "compound", value: new Map([["Enabled", list], ["Disabled", list]]) };
  const data: NbtTag = { type: "compound", value: new Map([["DataPacks", packs]]) };
  writeFileSync(join(world, "level.dat"), gzipSync(writeNbt({ name: "", tag: { type: "compound", value: new Map([["Data", data]]) } }, "java")));
  return world;
}

describe("ワールド同梱のリソースパックと構造物（#669）", () => {
  /** -o の場所に level.dat だけの BE ワールドを書く、Chunker を起動する java の代わり。 */
  const convert = (dir: string, world: string) => {
    const level = join(dir, "level.dat"), java = join(dir, "fake-java.sh");
    writeFileSync(level, writeBedrockLevelDat({ storageVersion: 10, root: { name: "", tag: nbt.compound({}) } }));
    writeFileSync(java, `#!/bin/sh\nwhile [ "$1" != "-o" ]; do shift; done\nmkdir -p "$2"\ncp '${level}' "$2/level.dat"\n`);
    chmodSync(java, 0o755);
    const report = convertWorld(world, join(dir, "bedrock"), { java, chunkerJar: join(dir, "none.jar") });
    const warnings = collectWarnings(report);
    return { report, codes: warnings.map(w => w.code), markdown: renderMarkdownReport(report, warnings, { converterVersion: "x", chunkerVersion: "x", mappingJavaVersion: "x" }) };
  };
  it.skipIf(process.platform === "win32")("あれば変換の結果と Markdown に警告が出る", () => {
    const dir = tmp(), world = minimalJavaWorld(dir);
    writeFileSync(join(world, "resources.zip"), "abc");
    mkdirSync(join(world, "generated/demo/structures"), { recursive: true });
    writeFileSync(join(world, "generated/demo/structures/room.nbt"), "");
    const { report, codes, markdown } = convert(dir, world);
    expect(report.resourcePacks).toEqual([{ file: "resources.zip", bytes: 3 }]);
    expect(report.generatedStructures).toEqual([{ namespace: "demo", directory: "generated/demo/structures", files: ["room.nbt"] }]);
    expect(codes).toEqual(["WORLD_RESOURCE_PACK", "WORLD_RESOURCE_PACK_UNREADABLE", "WORLD_GENERATED_STRUCTURES"]);
    for (const code of codes) expect(markdown).toContain(`| ${code} |`);
  });
  it.skipIf(process.platform === "win32")("データパックの JSON 化は変換全体で1回だけ（#784）", () => {
    const dir = tmp(), world = minimalJavaWorld(dir);
    const stringify = vi.spyOn(JSON, "stringify");
    try {
      convert(dir, world);
      expect(stringify.mock.calls.filter(([value]) => value && typeof value === "object" && "packs" in value && "schemaVersion" in value)).toHaveLength(1);
    } finally { stringify.mockRestore(); }
  });
  it.skipIf(process.platform === "win32")("なければ警告もレポートの項目も出ない", () => {
    const dir = tmp();
    const { report, codes } = convert(dir, minimalJavaWorld(dir));
    expect(report).not.toHaveProperty("resourcePacks");
    expect(report).not.toHaveProperty("generatedStructures");
    expect(codes).toEqual([]);
  });
});

describe("入力ワールドのシンボリックリンク（#626）", () => {
  const javaWorld = (dir: string): string => {
    const world = minimalJavaWorld(dir);
    writeFileSync(join(dir, "outside.txt"), "outside");
    mkdirSync(join(dir, "outside-dir"));
    return world;
  };
  /** 引数を記録して失敗する、Chunker を起動する java の代わり。 */
  const fakeJava = (dir: string): { java: string; args: string } => {
    const java = join(dir, "fake-java.sh");
    const args = join(dir, "args.txt");
    writeFileSync(java, `#!/bin/sh\nprintf '%s\\n' "$@" > '${args}'\nexit 3\n`);
    chmodSync(java, 0o755);
    return { java, args };
  };
  const convertTemps = (): string[] => readdirSync(tmpdir()).filter(name => name.startsWith("je2be-convert-") && !name.startsWith("je2be-convert-test-"));
  const links: [string, (dir: string, world: string) => void][] = [
    ["直下のファイル", (dir, world) => symlinkSync(join(dir, "outside.txt"), join(world, "linked.txt"))],
    ["直下のディレクトリ", (dir, world) => symlinkSync(join(dir, "outside-dir"), join(world, "linked"))],
    ["datapacks/ 内のファイル", (dir, world) => symlinkSync(join(dir, "outside.txt"), join(world, "datapacks", "linked.zip"))],
    ["datapacks/ 内のディレクトリ", (dir, world) => symlinkSync(join(dir, "outside-dir"), join(world, "datapacks", "linked"))],
    ["パック内のファイル", (dir, world) => symlinkSync(join(dir, "outside.txt"), join(world, "datapacks", "pack", "pack.mcmeta"))],
  ];
  it.skipIf(process.platform === "win32").each(links)("%s のリンクを辿らずに拒否し、出力も一時ディレクトリも残さない", (_, link) => {
    const dir = tmp();
    const world = javaWorld(dir);
    link(dir, world);
    const { java, args } = fakeJava(dir);
    const out = join(dir, "bedrock");
    const before = convertTemps();
    for (const rewrite of [undefined, { commandsJson: join(dir, "none"), blocksJson: join(dir, "none"), mappingsJson: join(dir, "none") }]) {
      expect(() => convertWorld(world, out, { java, chunkerJar: join(dir, "none.jar"), ...(rewrite ? { rewrite } : {}) })).toThrow(/シンボリックリンク/);
    }
    expect(existsSync(out)).toBe(false);
    expect(existsSync(args)).toBe(false);
    expect(convertTemps()).toEqual(before);
    expect(readFileSync(join(dir, "outside.txt"), "utf8")).toBe("outside");
  });

  it.skipIf(process.platform === "win32")("ownedInput では作業コピーを作らず、渡したワールドをそのまま Chunker に渡す", () => {
    const dir = tmp();
    const world = javaWorld(dir);
    const { java, args } = fakeJava(dir);
    const mappingsJson = join(dir, "mappings.json");
    writeFileSync(mappingsJson, JSON.stringify({ schemaVersion: 1, source: { sha256: {} }, blocks: [], items: [] }));
    for (const name of ["LICENSE.geyser.txt", "NOTICE.txt"]) writeFileSync(join(dir, name), name);
    const rewrite = { commandsJson: join(dir, "none"), blocksJson: join(dir, "none"), mappingsJson };
    const chunkerJar = join(dir, "chunker.jar");
    writeFileSync(chunkerJar, "");
    const input = () => { const lines = readFileSync(args, "utf8").split("\n"); return lines[lines.indexOf("-i") + 1]; };
    // 直接呼び出しでは原本を汚さないよう作業コピーを Chunker に渡す。
    expect(() => convertWorld(world, join(dir, "copied"), { java, chunkerJar, rewrite })).toThrow();
    expect(input()).not.toBe(world);
    expect(input()).toMatch(/je2be-convert-/);
    rmSync(args);
    expect(() => convertWorld(world, join(dir, "owned"), { java, chunkerJar, rewrite, ownedInput: true })).toThrow();
    expect(input()).toBe(world);
  });

  describe.skipIf(process.platform === "win32")("許諾表示（#670）", () => {
    const notices = ["LICENSE.geyser.txt", "NOTICE.geyser.txt", "THIRD_PARTY_NOTICES.md"];
    /** Chunker の代わりに、-o の出力先へ level.dat だけを置く。 */
    const setup = () => {
      const dir = tmp();
      const world = javaWorld(dir);
      const level = join(dir, "bedrock-level.dat");
      writeFileSync(level, writeBedrockLevelDat({ storageVersion: 10, root: { name: "", tag: nbt.compound({}) } }));
      const java = join(dir, "fake-chunker.sh");
      writeFileSync(java, `#!/bin/sh\nwhile [ "$1" != "-o" ]; do shift; done\nmkdir -p "$2"\ncp '${level}' "$2/level.dat"\n`);
      chmodSync(java, 0o755);
      const chunkerJar = join(dir, "chunker.jar");
      writeFileSync(chunkerJar, "");
      const mappingsJson = join(dir, "mappings.json");
      writeFileSync(mappingsJson, JSON.stringify({ schemaVersion: 1, source: { sha256: {} }, blocks: [], items: [] }));
      return { dir, world, out: join(dir, "bedrock"), opts: { java, chunkerJar }, rewrite: { commandsJson: join(dir, "none"), blocksJson: join(dir, "none"), mappingsJson } };
    };

    it("対応表を使えば、パックに入る対応が空でもワールド直下と初期化パックの両方に同じ表示を置く", () => {
      const { dir, world, out, opts, rewrite } = setup();
      writeFileSync(join(dir, "LICENSE.geyser.txt"), "geyser license");
      writeFileSync(join(dir, "NOTICE.txt"), "geyser notice");
      convertWorld(world, out, { ...opts, rewrite });
      for (const target of [out, join(out, "behavior_packs", "je2be_init")]) {
        expect(notices.map(name => readFileSync(join(target, name), "utf8"))).toEqual([
          "geyser license", "geyser notice", readFileSync(join(root, "THIRD_PARTY_NOTICES.md"), "utf8"),
        ]);
      }
    });

    it("対応表を使わなければ表示を置かない", () => {
      const { world, out, opts } = setup();
      convertWorld(world, out, opts);
      for (const target of [out, join(out, "behavior_packs", "je2be_init")]) {
        for (const name of notices) expect(existsSync(join(target, name))).toBe(false);
      }
    });

    it("対応表の横に許諾表示がなければ、Chunker を動かす前に失敗する", () => {
      const { world, out, opts, rewrite } = setup();
      expect(() => convertWorld(world, out, { ...opts, rewrite })).toThrow(/許諾表示がありません.*LICENSE\.geyser\.txt/);
      expect(existsSync(out)).toBe(false);
    });
  });
});
