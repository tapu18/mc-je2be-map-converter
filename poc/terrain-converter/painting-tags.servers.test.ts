// #1299: the converter puts the Java tags of saved paintings on the paintings that Chunker writes. Selectors with tag= then find
// the same paintings in BDS as in Java.
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { child, nbtToPlain } from "@je2be/core";
import { convertWorld, INIT_LOG_MARK } from "@je2be/converter";
import { JavaWorld } from "../../packages/converter/src/java-world.ts";
import { collectWarnings } from "../../packages/converter/src/convert-report.ts";
import servers from "../../tools/servers.json" with { type: "json" };

const conversion = { java: paths.java, chunkerJar: join(paths.servers, "tools", `chunker-cli-${servers.chunker.version}.jar`) };
const area: [number, number, number, number] = [0, 0, 15, 15];

/**
 * Base block, facing (0 south, 1 west, 2 north, 3 east), variant and tags. Two paintings share a block between facing walls.
 * Two in a corner overlap, and Java drops one at its next check and Bedrock another when it loads them (#1299).
 */
const paintings: [pos: [number, number, number], facing: number, variant: string, tags: string[]][] = [
  [[1, -50, 5], 0, "kebab", ["a", "corner"]],
  [[1, -50, 5], 2, "alban", ["a", "corner", "north"]],
  [[4, -50, 5], 0, "pool", ["a", "b"]],
  [[8, -50, 5], 0, "wanderer", ["b"]],
  [[10, -50, 5], 0, "bomb", []],
  [[1, -50, 10], 3, "skeleton", ["a", "east"]],
  [[12, -50, 14], 2, "graham", ["c"]],
  [[14, -50, 8], 1, "aztec", ["a", "c"]],
];
const tags = ["a", "b", "c", "corner", "east", "north"];

/** Commands that change the paintings, in order, after the counts. */
const changes = [
  "execute as @e[type=painting,tag=c] at @s run tp @s ~ ~ ~",
  "kill @e[type=painting,tag=a]",
];

interface Probe { counts: Record<string, number>; changes: number[]; left: number }

async function probeJava(world: string): Promise<Probe> {
  const java = await JavaServer.start({ world, forceload: area });
  try {
    const count = async (selector: string) => {
      const response = await java.exec(`execute if entity ${selector}`);
      if (response.trim() === "Test failed") return 0;
      const found = /^Test passed\. Count: (\d+)$/.exec(response.trim());
      if (!found) throw new Error(`${selector}: ${response}`);
      return Number(found[1]);
    };
    // Java checks every 100 ticks that a painting has a wall and no other painting in its way, and drops it otherwise.
    await new Promise(resolve => setTimeout(resolve, 8000));
    expect(await count("@e[type=item]")).toBe(0);
    const counts: Record<string, number> = {};
    for (const tag of tags) counts[tag] = await count(`@e[type=painting,tag=${tag}]`);
    const done: number[] = [];
    for (const command of changes) {
      const response = await java.exec(command);
      const killed = /^Killed (\d+) entities$/.exec(response.trim()), teleported = response.match(/Teleported /g);
      if (!killed && !teleported) throw new Error(`${command}: ${response}`);
      done.push(killed ? Number(killed[1]) : teleported!.length);
    }
    return { counts, changes: done, left: await count("@e[type=painting]") };
  } finally {
    await java.stop();
  }
}

const sortPlaces = (places: number[][]) => places.map(p => p.map(n => Number(n.toFixed(4)))).sort((a, b) => a[0]! - b[0]! || a[2]! - b[2]! || a[1]! - b[1]!);

it("puts the Java tags of saved paintings on the converted paintings", async () => {
  const work = mkdtempSync(join(tmpdir(), "je2be-painting-tags-"));
  try {
    const java = await JavaServer.start({ forceload: area });
    try {
      for (const wall of ["0 -55 4 15 -45 4", "0 -55 4 0 -45 15", "0 -55 15 15 -45 15", "15 -55 4 15 -45 15", "1 -50 6 1 -50 6"]) {
        expect(await java.exec(`fill ${wall} minecraft:stone`)).toMatch(/filled/i);
      }
      for (const [[x, y, z], facing, variant, list] of paintings) {
        const command = `summon minecraft:painting ${x} ${y} ${z} {block_pos:[I;${x},${y},${z}],facing:${facing}b,variant:"minecraft:${variant}",Tags:${JSON.stringify(list)}}`;
        expect(await java.exec(command), command).toMatch(/Summoned/);
      }
      // A frame is a block in Bedrock, so its tags stay a warning.
      expect(await java.exec('summon minecraft:item_frame 12 -50 5 {block_pos:[I;12,-50,5],Facing:3b,Tags:["a"]}')).toMatch(/Summoned/);
    } finally {
      await java.stop();
    }
    const source = join(work, "java");
    cpSync(java.worldDirectory, source, { recursive: true });
    const saved = [...new JavaWorld(source).entities()].filter(entity => child(entity, "id")?.value === "minecraft:painting").map(nbtToPlain) as { Pos: number[]; Tags?: string[] }[];
    expect(saved).toHaveLength(paintings.length);
    const javaPlaces = Object.fromEntries(tags.map(tag => [tag, sortPlaces(saved.filter(p => p.Tags?.includes(tag)).map(p => p.Pos))]));

    const expected = await probeJava(source);
    expect(expected).toEqual({ counts: { a: 5, b: 2, c: 2, corner: 2, east: 1, north: 1 }, changes: [2, 5], left: 3 });

    const output = join(work, "bedrock");
    const report = convertWorld(source, output, conversion);
    expect(report.entities.chunker).toBe(paintings.length + 1);
    expect(collectWarnings(report).filter(warning => warning.code === "ENTITY_CHUNKER_TAGS")).toMatchObject([{ code: "ENTITY_CHUNKER_TAGS" }]);
    expect(report.entities.fields).toMatchObject([{ type: "minecraft:item_frame", field: "Tags" }]);

    const bds = await BedrockServer.start({ world: output, tickingArea: area });
    try {
      await bds.waitForLog(line => line.includes(INIT_LOG_MARK), 30_000, "init pack");
      expect((await bds.request<unknown[]>("entities", { query: { type: "minecraft:item" } })).result).toEqual([]);
      for (const tag of tags) {
        const found = await bds.request<{ pos: number[] }[]>("entities", { query: { type: "minecraft:painting", tags: [tag] } });
        expect(found.ok).toBe(true);
        expect(sortPlaces(found.result!.map(p => p.pos)), tag).toEqual(javaPlaces[tag]);
      }
      const counts: Record<string, number> = {};
      for (const tag of tags) counts[tag] = (await bds.exec(`testfor @e[type=painting,tag=${tag}]`)).result?.successCount ?? 0;
      const done: number[] = [];
      for (const command of changes) done.push((await bds.exec(command)).result?.successCount ?? 0);
      const left = (await bds.exec("testfor @e[type=painting]")).result?.successCount ?? 0;
      expect({ counts, changes: done, left }).toEqual(expected);
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
