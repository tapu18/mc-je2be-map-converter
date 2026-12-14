import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { BedrockServer, createDataPack, JavaServer, paths, waitBedrockTicks } from "@je2be/bridge";
import { DEFAULT_CHUNKER_FORMAT } from "@je2be/converter";
import { buildMcstructure, nbt, readNbt, writeNbt, type NbtCompound } from "@je2be/core";
import { readSavedStructure } from "../../packages/bridge/src/saved-structure.ts";

const origin = "10 -48 10";
const loader = "5 -50 5";
const native = "4 -50 5";
const nativePower = "4 -49 5";
const nativeTarget = "9 -48 10";
const power = "5 -49 5";
const javaNames = ["probe:first", "probe:second"] as const;
const materials = ["minecraft:gold_block", "minecraft:emerald_block"] as const;

function fixture(material: string): NbtCompound {
  const ints = (...values: number[]) => nbt.list("int", values.map(nbt.int));
  return nbt.compound({
    DataVersion: nbt.int(4671),
    size: ints(3, 1, 1),
    palette: nbt.list("compound", [material, "minecraft:air"].map(Name => nbt.compound({ Name: nbt.string(Name) }))),
    blocks: nbt.list("compound", [0, 1].map(i => nbt.compound({ pos: ints(i, 0, 0), state: nbt.int(i) }))),
    entities: nbt.list("compound", []),
  });
}

// 合成データの ID は両エディションで共通。状態・エンティティを持つテンプレートの変換は #950。
function toBedrock(file: string): Uint8Array {
  const { tag } = readNbt(gunzipSync(readFileSync(file)), "java");
  if (tag.type !== "compound") throw new Error("invalid template root");
  const { size, palette, blocks } = Object.fromEntries(tag.value);
  if (size?.type !== "list" || palette?.type !== "list" || blocks?.type !== "list") throw new Error("invalid fixture");
  const vector = (values: (typeof size)["value"]): [number, number, number] => {
    const [x, y, z] = values;
    if (x?.type !== "int" || y?.type !== "int" || z?.type !== "int") throw new Error("invalid vector");
    return [x.value, y.value, z.value];
  };
  return buildMcstructure({
    size: vector(size.value),
    fillAir: false,
    blocks: blocks.value.map(block => {
      if (block.type !== "compound") throw new Error("invalid block");
      const pos = block.value.get("pos");
      const state = block.value.get("state");
      if (pos?.type !== "list" || state?.type !== "int") throw new Error("invalid block fields");
      const row = palette.value[state.value];
      const name = row?.type === "compound" && row.value.get("Name");
      if (!name || name.type !== "string") throw new Error("invalid block name");
      return { pos: vector(pos.value), name: name.value };
    }),
  });
}

function nativeLoader(name: string): Uint8Array {
  return buildMcstructure({
    size: [1, 1, 1],
    blocks: [{
      pos: [0, 0, 0],
      name: "minecraft:structure_block",
      states: { structure_block_type: "load" },
      blockEntity: nbt.compound({
        id: nbt.string("StructureBlock"),
        data: nbt.int(2),
        structureName: nbt.string(name),
        xStructureOffset: nbt.int(5), yStructureOffset: nbt.int(2), zStructureOffset: nbt.int(5),
        xStructureSize: nbt.int(3), yStructureSize: nbt.int(1), zStructureSize: nbt.int(1),
        ignoreEntities: nbt.byte(1),
        integrity: nbt.float(100),
      }),
    }],
  });
}

it("probes generated structure loading, command-based replacement and native redstone loading", async () => {
  const work = mkdtempSync(join(tmpdir(), "je2be-generated-"));
  const source = join(work, "source");
  const generated = join(source, "generated", "probe", "structure");
  mkdirSync(generated, { recursive: true });
  const bytes = (material: string) => gzipSync(writeNbt({ name: "", tag: fixture(material) }, "java"));
  writeFileSync(join(generated, "first.nbt"), bytes(materials[0]));
  writeFileSync(join(generated, "second.nbt"), bytes(materials[1]));
  const legacy = join(source, "generated", "probe", "structures");
  mkdirSync(legacy, { recursive: true });
  writeFileSync(join(legacy, "legacy.nbt"), bytes(materials[0]));
  const javaPack = join(work, "probe");
  const functions = join(javaPack, "data", "probe", "function");
  mkdirSync(functions, { recursive: true });
  writeFileSync(join(javaPack, "pack.mcmeta"), JSON.stringify({ pack: { description: "probe", min_format: 1, max_format: 999 } }));
  writeFileSync(join(functions, "pulse.mcfunction"), [
    `setblock ${power} redstone_block`,
    `setblock ${power} air`,
    "",
  ].join("\n"));
  const pack = createDataPack({
    first: toBedrock(join(generated, "first.nbt")),
    second: toBedrock(join(generated, "second.nbt")),
    loader: nativeLoader("je2be:first"),
    other_loader: nativeLoader("je2be:second"),
  });
  try {
    const java = await JavaServer.start({ world: source, datapacks: [javaPack], forceload: [0, 0, 15, 15] });
    try {
      const cmd = (command: string) => java.exec(command);
      const checkBlock = async (pos: string, block: string) =>
        expect(await cmd(`execute if block ${pos} ${block}`)).toBe("Test passed");
      await cmd(`setblock ${loader} structure_block[mode=load]{mode:"LOAD",name:"${javaNames[0]}",posX:5,posY:2,posZ:5,sizeX:3,sizeY:1,sizeZ:1,ignoreEntities:1b}`);
      await cmd(`fill ${origin} 12 -48 10 diamond_block`);
      await checkBlock(origin, "diamond_block");
      await cmd(`setblock ${power} redstone_block`);
      expect(await cmd("place template probe:legacy 12 -45 12")).toContain("There is no template");
      await checkBlock(origin, materials[0]);
      await checkBlock("11 -48 10", "air");
      await checkBlock("12 -48 10", "diamond_block");
      await cmd(`setblock ${power} air`);

      await cmd(`data modify block ${loader} name set value "${javaNames[1]}"`);
      expect(await cmd(`data get block ${loader} name`)).toContain(javaNames[1]);
      expect(await cmd(`execute if data block ${loader} {name:"${javaNames[1]}"}`)).toMatch(/^Test passed/);
      expect(await cmd(`execute unless data block ${loader} {name:"${javaNames[0]}"}`)).toBe("Test passed");
      await checkBlock(origin, materials[0]); // 更新だけではロードしない
      await cmd("function probe:pulse");
      await checkBlock(origin, materials[1]);
      await checkBlock(power, "air");
      await cmd(`data modify storage probe:input room set value "${javaNames[0]}"`);
      await cmd(`data modify block ${loader} name set string storage probe:input room`);
      expect(await cmd(`data get block ${loader} name`)).toContain(javaNames[0]);
      await cmd("fill 8 -46 8 12 -46 12 diamond_block");
      const rotate = async (rotation: string) => {
        await cmd(`data merge block ${loader} {posY:4,rotation:"${rotation}"}`);
        await cmd(`setblock ${power} redstone_block`);
        await checkBlock("10 -46 10", materials[0]);
        await cmd(`setblock ${power} air`);
      };
      await rotate("CLOCKWISE_180");
      await checkBlock("9 -46 10", "air");
      await checkBlock("8 -46 10", "diamond_block");
      await cmd("fill 8 -46 8 12 -46 12 diamond_block");
      await rotate("COUNTERCLOCKWISE_90");
      await checkBlock("10 -46 9", "air");
      await checkBlock("10 -46 8", "diamond_block");
      await cmd(`data merge block ${loader} {posY:2,rotation:"NONE",name:"${javaNames[1]}"}`);
      await cmd(`setblock ${origin} diamond_block`); // Chunker 側の赤石ロードを検知する対照
    } finally {
      await java.stop();
    }

    const world = join(work, "bedrock");
    const config = JSON.parse(readFileSync(new URL("../../tools/servers.json", import.meta.url), "utf8")) as { chunker: { version: string } };
    execFileSync(paths.java, [
      "-jar", join(paths.servers, "tools", `chunker-cli-${config.chunker.version}.jar`),
      "-i", join(paths.javaServer, "je2be-test"), "-f", DEFAULT_CHUNKER_FORMAT, "-o", world,
    ]);
    const bds = await BedrockServer.start({ world, behaviorPacks: [pack], tickingArea: [0, 0, 15, 15] });
    try {
      const cmd = async (command: string, count = 1) =>
        expect(await bds.exec(command), command).toMatchObject({ ok: true, result: { successCount: count } });
      const checkBlock = (pos: string, block: string) => cmd(`execute if block ${pos} ${block} run say match`);
      await checkBlock(origin, "diamond_block");
      await checkBlock(loader, 'minecraft:structure_block ["structure_block_type"="load"]');
      await cmd(`setblock ${power} redstone_block`);
      await waitBedrockTicks(bds, 4);
      await checkBlock(origin, "diamond_block");
      await cmd(`setblock ${power} air`);
      await cmd(`structure save je2be:chunker_loader ${loader} ${loader} false disk true`);
      // Chunker が保存した参照 ID を BDS 内に補うと、同じ LOAD ブロックが動く。
      await cmd("setblock 13 -48 13 emerald_block");
      await cmd("structure save probe:second 13 -48 13 13 -48 13 false memory true");
      await waitBedrockTicks(bds, 4);
      await cmd(`setblock ${power} redstone_block`);
      await waitBedrockTicks(bds, 4);
      await checkBlock(origin, materials[1]);
      await cmd(`setblock ${power} air`);

      for (const command of [
        `data get block ${loader} name`,
        `data modify block ${loader} name set value "je2be:first"`,
        `execute if data block ${loader} {name:"je2be:first"} run say match`,
      ]) {
        const result = await bds.exec(command);
        expect(result).toMatchObject({ ok: false, error: expect.stringContaining('Unexpected "data"') });
      }

      await cmd(`setblock 11 -48 10 diamond_block`);
      await cmd(`structure load je2be:first ${origin}`);
      await checkBlock(origin, materials[0]);
      await checkBlock("11 -48 10", "air");
      await checkBlock("12 -48 10", "diamond_block");
      await cmd(`structure load je2be:second ${origin}`);
      await checkBlock(origin, materials[1]);

      for (const [anchor, rotation, air, preserved] of [
        ["8 -46 10", "180_degrees", "9 -46 10", "8 -46 10"],
        ["10 -46 8", "270_degrees", "10 -46 9", "10 -46 8"],
      ] as const) {
        await cmd("fill 8 -46 8 12 -46 12 diamond_block");
        await cmd(`structure load je2be:first ${anchor} ${rotation}`);
        await checkBlock("10 -46 10", materials[0]);
        await checkBlock(air, "air");
        await checkBlock(preserved, "diamond_block");
      }

      await cmd(`setblock ${nativeTarget} diamond_block`);
      await cmd(`structure load je2be:loader ${native}`);
      await waitBedrockTicks(bds, 4);
      await checkBlock(nativeTarget, "diamond_block");
      await cmd(`setblock ${nativePower} redstone_block`);
      await waitBedrockTicks(bds, 4);
      await checkBlock(nativeTarget, materials[0]);
      await cmd(`setblock ${nativePower} air`);
      await waitBedrockTicks(bds, 4);
      await cmd(`structure save je2be:native_loader ${native} ${native} false disk true`);
      await cmd(`structure load je2be:other_loader ${native}`);
      await waitBedrockTicks(bds, 4);
      await checkBlock(nativeTarget, materials[0]);
      await cmd(`setblock ${nativePower} redstone_block`);
      await waitBedrockTicks(bds, 4);
      await checkBlock(nativeTarget, materials[1]);
    } finally {
      await bds.stop();
    }
    const db = join(paths.bedrockServer, "worlds", "je2be-test", "db");
    for (const [saved, id] of [["je2be:chunker_loader", "probe:second"], ["je2be:native_loader", "je2be:first"]] as const) {
      let tag = readNbt(readSavedStructure(db, saved), "bedrock").tag;
      for (const key of ["structure", "palette", "default", "block_position_data", "0", "block_entity_data"]) {
        if (tag.type !== "compound") throw new Error(`missing ${key}`);
        const child = tag.value.get(key);
        if (!child) throw new Error(`missing ${key}`);
        tag = child;
      }
      if (tag.type !== "compound") throw new Error("missing saved block entity");
      expect(Object.fromEntries(tag.value)).toMatchObject({
        structureName: nbt.string(id),
        data: nbt.int(2),
        xStructureOffset: nbt.int(5), yStructureOffset: nbt.int(2), zStructureOffset: nbt.int(5),
        ignoreEntities: nbt.byte(1),
      });
    }
  } finally {
    rmSync(pack, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});
