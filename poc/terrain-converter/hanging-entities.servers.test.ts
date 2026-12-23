// #637・#852: Java が保存した額縁・絵画を、BDS のブロックと構造物データで照合する。
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { child, nbt, nbtToPlain, readNbt, writeNbt } from "@je2be/core";
import { convertWorld, DEFAULT_CHUNKER_FORMAT, INIT_LOG_MARK, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { JavaWorld } from "../../packages/converter/src/java-world.ts";
import { collectWarnings, describeScope } from "../../packages/converter/src/convert-report.ts";
import { readSavedStructure } from "../../packages/bridge/src/saved-structure.ts";
import servers from "../../tools/servers.json" with { type: "json" };

const versions = process.env.JE2BE_HANGING_LEGACY === "1" ? [servers.java.version, "1.20.4", "1.21.4"] : [servers.java.version];
const conversion = { java: paths.java, chunkerJar: join(paths.servers, "tools", `chunker-cli-${servers.chunker.version}.jar`) };
const structureName = "je2be:hanging_entities";
const paintingPositions = [[8.5, -49.5, 5.03125], [13, -49.5, 5.03125]];

function writeTestMap(source: JavaWorld, modern: boolean, dataVersion: number): void {
  const tag = nbt.compound({
    DataVersion: nbt.int(dataVersion),
    data: nbt.compound({
      dimension: nbt.string("minecraft:overworld"), xCenter: nbt.int(0), zCenter: nbt.int(0),
      scale: nbt.byte(0), trackingPosition: nbt.byte(0), locked: nbt.byte(1),
      colors: { type: "byteArray", value: new Int8Array(128 * 128).fill(5) },
    }),
  });
  const folder = modern ? join(source.dir, "data", "minecraft", "maps") : join(source.dir, "data");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, modern ? "7.dat" : "map_7.dat"), gzipSync(writeNbt({ name: "", tag }, "java")));
}

async function verifyBedrock(world: string, throughConverter: boolean): Promise<void> {
  const bds = await BedrockServer.start({ world, tickingArea: [0, 0, 15, 15] });
  try {
    if (throughConverter) await bds.waitForLog(line => line.includes(INIT_LOG_MARK), 30_000, "init pack");
    const blocks = await bds.request<{ pos: number[]; type: string; states: Record<string, unknown> }[]>("blocks", { from: [1, -50, 5], to: [5, -50, 5] });
    expect(blocks.ok).toBe(true);
    expect(blocks.result?.filter(block => block.type !== "minecraft:air")).toMatchObject([
      { pos: [1, -50, 5], type: "minecraft:frame", states: { facing_direction: 3, item_frame_map_bit: false } },
      { pos: [3, -50, 5], type: "minecraft:glow_frame", states: { facing_direction: 3, item_frame_map_bit: false } },
      { pos: [5, -50, 5], type: "minecraft:frame", states: { facing_direction: 3, item_frame_map_bit: true } },
    ]);
    const paintings = await bds.request<{ pos: number[]; rot: number[] }[]>("entities", { query: { type: "minecraft:painting" } });
    expect(paintings.ok).toBe(true);
    expect(paintings.result?.sort((a, b) => a.pos[0]! - b.pos[0]!)).toMatchObject(paintingPositions.map(pos => ({ pos, rot: [0, 180] })));
    // Chunker alone drops a painting's Java tags, and the converter puts them back (#1299).
    const tagged = async (tag: string) => (await bds.request<unknown[]>("entities", { query: { type: "minecraft:painting", tags: [tag] } })).result;
    expect(await tagged("probe")).toHaveLength(throughConverter ? 1 : 0);
    if (throughConverter) {
      const control = await bds.request<unknown[]>("entities", { query: { type: "minecraft:armor_stand", tags: ["replaced"] } });
      expect(control.ok).toBe(true);
      expect(control.result).toHaveLength(1);
    }
    expect((await bds.exec(`structure save ${structureName} 0 -52 3 15 -47 6 true disk true`)).result?.successCount).toBe(1);
    expect((await bds.exec("tag @e[type=painting] add added")).ok).toBe(true);
    expect(await tagged("added")).toHaveLength(2);
  } finally {
    await bds.stop();
  }

  const db = join(paths.bedrockServer, "worlds", "je2be-test", "db");
  const structure = child(readNbt(readSavedStructure(db, structureName), "bedrock").tag, "structure");
  const blockData = child(child(child(structure, "palette"), "default"), "block_position_data");
  if (blockData?.type !== "compound") throw new Error("missing structure block positions");
  const frames = [...blockData.value.values()].map(entry => {
    const block = child(entry, "block_entity_data");
    if (block?.type !== "compound") throw new Error("missing frame block entity");
    return nbtToPlain(block) as { x: number };
  }).sort((a, b) => a.x - b.x);
  expect(frames).toMatchObject([
    { id: "ItemFrame", x: 1, y: -50, z: 5, Item: { Name: "minecraft:diamond", Count: 1 }, ItemRotation: 135 },
    { id: "GlowItemFrame", x: 3, y: -50, z: 5, Item: { Name: "minecraft:emerald", Count: 1 }, ItemRotation: 270 },
    { id: "ItemFrame", x: 5, y: -50, z: 5, Item: { Name: "minecraft:filled_map", Count: 1, tag: { map_uuid: "7" } }, ItemRotation: 0 },
  ]);
  for (const field of ["Invisible", "Fixed", "CustomName", "Tags"]) for (const frame of frames) expect(frame).not.toHaveProperty(field);

  const entityData = child(structure, "entities");
  if (entityData?.type !== "list") throw new Error("missing structure entities");
  const paintings = entityData.value.filter(entity => child(entity, "identifier")?.value === "minecraft:painting");
  expect(paintings.map(entity => child(entity, "Motif")?.value).sort()).toEqual(["Kebab", "Pool"]);
  const paintingTags = paintings.map(entity => [child(entity, "Motif")?.value, (nbtToPlain(entity) as { Tags: string[] }).Tags]).sort();
  expect(paintingTags).toEqual([["Kebab", throughConverter ? ["probe"] : []], ["Pool", []]]);
  for (const painting of paintings.map(nbtToPlain)) {
    expect(painting).not.toHaveProperty("CustomName");
  }
}

it.each(versions)("converts hanging entities from Java %s through Chunker and loads them in BDS", async (version) => {
  const work = mkdtempSync(join(tmpdir(), "je2be-hanging-"));
  try {
    const modern = version === servers.java.version;
    const runtime = modern ? undefined : await setupJavaGrammar(javaGrammarSources().find(source => source.version === version)!);
    const java = await JavaServer.start({ runtime, forceload: [0, 0, 15, 15] });
    try {
      expect(await java.exec("fill 0 -55 4 15 -45 4 minecraft:stone")).toMatch(/filled/i);
      expect(await java.exec("setblock 7 -51 8 minecraft:stone")).toMatch(/Changed/);
      const oldItem = version === "1.20.4";
      const anchor = (x: number) => modern ? `block_pos:[I;${x},-50,5],` : "";
      const frame = (x: number, type: string, extra: string) =>
        `summon minecraft:${type} ${x} -50 5 {${anchor(x)}Facing:3b,${extra}}`;
      const item = (kind: string, extra = "") =>
        `Item:{id:"minecraft:${kind}",${oldItem ? "Count:1b" : "count:1"}${extra}}`;
      const painting = (x: number, motive: string, extra = "") =>
        `summon minecraft:painting ${x} -50 5 {${anchor(x)}${oldItem ? "Facing" : "facing"}:0b,variant:"minecraft:${motive}"${extra}}`;
      const commands = [
        frame(1, "item_frame", `${item("diamond")},ItemRotation:3b,Tags:["probe"],Invisible:1b,Fixed:1b,CustomName:${modern ? '"probe"' : "'\"probe\"'"}`),
        frame(3, "glow_item_frame", `${item("emerald")},ItemRotation:6b,Tags:["probe"]`),
        frame(5, "item_frame", item("filled_map", oldItem ? ",tag:{map:7}" : ',components:{"minecraft:map_id":7}')),
        painting(8, "kebab", `,Tags:["probe"],CustomName:${modern ? '"probe"' : "'\"probe\"'"}`),
        painting(12, "pool"),
        'summon minecraft:armor_stand 7.5 -50 8.5 {Tags:["replaced"]}',
      ];
      for (const command of commands) expect(await java.exec(command), command).toMatch(/Summoned/);
    } finally {
      await java.stop();
    }

    const source = new JavaWorld(java.worldDirectory);
    const dataVersion = runtime?.dataVersion ?? servers.java.dataVersion;
    expect(source.dataVersion()).toBe(dataVersion);
    const sourceRegion = [...source.entities()];
    const frames = sourceRegion.filter(entity => String(child(entity, "id")?.value).endsWith("item_frame"));
    expect(frames.map(nbtToPlain)).toEqual(expect.arrayContaining([
      expect.objectContaining({ ItemRotation: 3, Tags: ["probe"], Invisible: 1, Fixed: 1, CustomName: modern ? "probe" : '"probe"' }),
      expect.objectContaining({ ItemRotation: 6, Tags: ["probe"] }),
    ]));
    expect(frames).toHaveLength(3);
    const paintings = sourceRegion.filter(entity => child(entity, "id")?.value === "minecraft:painting");
    expect(paintings.map(nbtToPlain)).toEqual(expect.arrayContaining([
      expect.objectContaining({ variant: "minecraft:kebab", Tags: ["probe"], CustomName: modern ? "probe" : '"probe"', Pos: paintingPositions[0] }),
      expect.objectContaining({ variant: "minecraft:pool", Pos: paintingPositions[1] }),
    ]));
    writeTestMap(source, modern, dataVersion);

    const direct = join(work, "chunker");
    execFileSync(conversion.java, ["-jar", conversion.chunkerJar, "-i", source.dir, "-f", DEFAULT_CHUNKER_FORMAT, "-o", direct], {
      cwd: work, timeout: 120_000, stdio: "pipe",
    });
    await verifyBedrock(direct, false);

    if (modern) {
      const output = join(work, "converter");
      const report = convertWorld(source.dir, output, conversion);
      expect(report.entities).toMatchObject({ scheduled: 1, chunker: 5, skipped: [] });
      expect(report.entities.fields.map(field => field.field).sort()).toEqual(["CustomName", "CustomName", "Fixed", "Invisible", "Tags", "Tags"]);
      expect(report.entities.frameItems).toEqual({ containers: 3, items: 3, issues: [] });
      expect(collectWarnings(report).map(warning => warning.code).sort()).toEqual([
        ...Array(3).fill("ENTITY_CHUNKER_FRAME_FIELD"), "ENTITY_CHUNKER_PAINTING_NAME", ...Array(2).fill("ENTITY_CHUNKER_TAGS"),
      ]);
      expect(describeScope(report, { converterVersion: "test", chunkerVersion: servers.chunker.version, mappingJavaVersion: servers.java.version }).processed)
        .toContain("額縁・光る額縁・絵画の計 5 体を地形変換器 Chunker に渡した");
      await verifyBedrock(output, true);
      expect([...new JavaWorld(source.dir).entities()].map(nbtToPlain)).toEqual(sourceRegion.map(nbtToPlain));
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
