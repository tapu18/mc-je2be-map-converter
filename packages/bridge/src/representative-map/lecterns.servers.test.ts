import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { child, readNbt, type NbtTag } from "@je2be/core";
import { expect, it } from "vitest";
import { readSavedStructure } from "../saved-structure.ts";
import { paths } from "../paths.ts";
import type { PlaytestButton } from "../playtest.ts";
import type { Vec3 } from "../scenario/types.ts";
import { runRepresentativeMap } from "./run.ts";

const bookPages = ["Number 12", "Number 34\nRead this first", "Number 56"];
const book = (pages: string[], page = 1) =>
  `minecraft:lectern[facing=east,has_book=true]{Book:{id:"minecraft:written_book",count:1,components:{"minecraft:written_book_content":{title:"Clue",author:"Lab",pages:[${pages.map(raw => `{raw:${JSON.stringify(raw)}}`).join(",")}]}}},Page:${page}}`;
const button: PlaytestButton = { label: "Place the clue", pos: [2, -57, 3], facing: "south" };
const pos: Vec3 = [6, -57, 4];
const occupied: Vec3 = [7, -57, 4];
const keys = [pos.join(","), occupied.join(",")];
const scores = ["placed", "identical", "changed", "occupied", "outside", "unloaded"];
const finalPages = [bookPages[0]!, bookPages[1]!, "Number 78"];
// Java's Page 0 to 3 of a four-page book. Bedrock's page counts spreads of two pages (#1131).
const spreadPages = ["p0", "p1", "p2", "p3"];
const spreadPos = (page: number): Vec3 => [6 + page, -57, 8];

it("preserves the lectern book, orientation, selected page and setblock results through world conversion", async () => {
  const temp = mkdtempSync(join(tmpdir(), "je2be-lecterns-"));
  try {
    const result = await runRepresentativeMap({
      spawn: [2, -57, 2],
      setup: ["scoreboard objectives add clues dummy", `setblock ${occupied.join(" ")} gold_block`],
      sections: [{
        id: "lecterns",
        bounds: { from: [0, -58, 0], to: [12, -55, 12] },
        setup: [],
        datapack: { functions: { "test:place": [
          `execute store success score identical clues run setblock ${pos.join(" ")} ${book(bookPages)} replace`,
          `execute store result score changed clues run setblock ${pos.join(" ")} ${book(finalPages)} replace`,
          `execute store success score occupied clues run setblock ${occupied.join(" ")} ${book(bookPages)} keep`,
          `execute store success score outside clues run setblock 8 -1000 4 ${book(bookPages)}`,
          `execute store success score unloaded clues run setblock 10000 -57 10000 ${book(bookPages)}`,
          ...[0, 1, 2, 3].map(page => `setblock ${spreadPos(page).join(" ")} ${book(spreadPages, page)}`),
        ] } },
        commandBlocks: [
          { pos: [2, -57, 2], kind: "impulse", facing: "north", alwaysActive: false,
            command: `execute positioned 5.75 -57 4.75 store success score placed clues run setblock ~1 ~ ~ ${book(bookPages)}` },
          { pos: [2, -57, 1], kind: "chain", facing: "north", command: "function test:place" },
        ],
        buttons: [button],
        start: {
          id: "before-button",
          observe: { blocks: [pos, occupied].map(from => ({ from })) },
          required: keys.map(key => `blocks.${key}`),
        },
        steps: [{ button, ticks: 10 }],
        finish: {
          id: "after-button",
          observe: { scores: ["clues"], blocks: [{ from: occupied }] },
          required: [`blocks.${keys[1]}`, ...scores.map(score => `scores.clues.${score}`), `blockText.${keys[0]}`],
          extra: {
            java: async server => {
              const { blocks } = await server.dump({ blocks: { from: pos, to: pos } });
              const placed = blocks![0]!;
              expect(placed.type).toBe("minecraft:lectern");
              expect(placed.states).toMatchObject({ facing: "east", has_book: "true" });
              const data = placed.nbt as {
                Page: number;
                Book: { components: { "minecraft:written_book_content": { pages: { raw: string }[] } } };
              };
              expect(data.Page).toBe(1);
              const spreads = await server.dump({ blocks: { from: spreadPos(0), to: spreadPos(3) } });
              expect(spreads.blocks!.map(block => (block.nbt as { Page: number }).Page)).toEqual([0, 1, 2, 3]);
              return { blockText: { [keys[0]!]: data.Book.components["minecraft:written_book_content"].pages.map(page => page.raw) } };
            },
            bedrock: async server => {
              const read = await server.request<Record<string, string[]>>("blockText", { positions: [pos] });
              expect(read.result?.[keys[0]!]).toEqual(finalPages);
              const saved = await server.exec(`structure save je2be:lectern_observation ${pos.join(" ")} ${pos.join(" ")} false disk true`);
              expect(saved.result?.successCount).toBe(1);
              const spreads = await server.exec(`structure save je2be:lectern_spreads ${spreadPos(0).join(" ")} ${spreadPos(3).join(" ")} false disk true`);
              expect(spreads.result?.successCount).toBe(1);
              return { blockText: read.result! };
            },
          },
        },
      }],
    }, join(temp, "converted"));
    const section = result.sections[0]!;
    expect(section.status, JSON.stringify(section)).toBe("一致");
    if (!("checkpoints" in section)) throw Error("BDS results missing");
    expect(section.checkpoints[1]!.state.scores?.clues).toEqual({
      placed: 1, identical: 0, changed: 1, occupied: 0, outside: 0, unloaded: 0,
    });

    // Read the BDS-saved block entity independently of the generated asset and Script API.
    const db = join(paths.bedrockServer, "worlds", "je2be-test", "db");
    const saved = readNbt(readSavedStructure(db, "je2be:lectern_observation"), "bedrock").tag;
    const at = (root: NbtTag | undefined, ...parts: string[]) => parts.reduce(child, root);
    const palette = at(saved, "structure", "palette", "default");
    const blocks = child(palette, "block_palette");
    if (blocks?.type !== "list") throw Error("missing BDS block palette");
    expect(at(blocks.value[0], "states", "minecraft:cardinal_direction")?.value).toBe("east");
    const lectern = at(palette, "block_position_data", "0", "block_entity_data");
    expect(child(lectern, "hasBook")?.value).toBe(1);
    // Java's Page 1 is the second page, in Bedrock's first spread.
    expect(child(lectern, "page")?.value).toBe(0);
    expect(child(lectern, "totalPages")?.value).toBe(3);
    expect(at(lectern, "book", "Name")?.value).toBe("minecraft:written_book");
    const pages = at(lectern, "book", "tag", "pages");
    if (pages?.type !== "list") throw Error("missing BDS book pages");
    expect(pages.value.map(page => JSON.parse(String(child(page, "text")?.value)).rawtext[0].text)).toEqual(finalPages);

    const spreads = at(readNbt(readSavedStructure(db, "je2be:lectern_spreads"), "bedrock").tag, "structure", "palette", "default", "block_position_data");
    expect([0, 1, 2, 3].map(x => child(at(spreads, String(x), "block_entity_data"), "page")?.value)).toEqual([0, 0, 1, 1]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
