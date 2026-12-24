import type { CommandIR } from "../../command/parser.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { buildMcstructure } from "../../bedrock/mcstructure.ts";

export const lecternJavaVersion = "26.3";

export interface LecternBook {
  facing: string;
  title: string;
  author: string;
  generation: number;
  pages: string[];
  /** Java's `Page`, the page index from 0. */
  page: number;
}

type Placement = { book: LecternBook; keep: boolean } | { reason: string };

const fields = (tag: NbtTag | undefined, allowed: string[]) =>
  tag?.type === "compound" && [...tag.value.keys()].every(key => allowed.includes(key)) ? tag.value : undefined;
const string = (tag: NbtTag | undefined) => tag?.type === "string" ? tag.value : undefined;
const integer = (tag: NbtTag | undefined) => tag && ["int", "short", "byte"].includes(tag.type) ? Number(tag.value) : NaN;

export function lecternPlacement(command: CommandIR["command"]): Placement | undefined {
  if (command?.name !== "setblock") return;
  const [position, argument, mode] = command.nodes;
  const block = argument?.value;
  if (block?.kind !== "block" || block.id !== "minecraft:lectern" || !block.nbt) return;
  if (position?.value?.kind !== "coordinates" || position.value.coordinates.length !== 3 || block.tag) {
    return { reason: "書見台の設置位置が未対応" };
  }
  if (mode && !["replace", "keep"].includes(mode.name)) return { reason: `書見台の配置モード ${mode.name} は未対応` };

  const { facing = "north", powered = "false", has_book: hasBook } = block.states;
  if (powered !== "false" || hasBook !== "true" || !["north", "south", "east", "west"].includes(facing)
    || Object.keys(block.states).some(key => !["facing", "powered", "has_book"].includes(key))) {
    return { reason: "書見台の本の設置には has_book=true と非通電の状態が必要" };
  }
  const root = fields(block.nbt, ["Book", "Page"]);
  const book = fields(root?.get("Book"), ["id", "count", "components"]);
  const components = fields(book?.get("components"), ["minecraft:written_book_content"]);
  const content = fields(components?.get("minecraft:written_book_content"), ["title", "author", "generation", "pages", "resolved"]);
  if (!content || string(book?.get("id")) !== "minecraft:written_book" || (book?.has("count") && integer(book.get("count")) !== 1)) {
    return { reason: "書見台の本はコンポーネント形式の written_book 1 冊に対応" };
  }
  const titleTag = content.get("title");
  const title = string(titleTag) ?? string(fields(titleTag, ["raw"])?.get("raw"));
  const author = string(content.get("author"));
  const pages = content.get("pages");
  const page = root?.has("Page") ? integer(root.get("Page")) : 0;
  const generation = content.has("generation") ? integer(content.get("generation")) : 0;
  if (!title || title.length > 16 || author === undefined || author.length > 256 || pages?.type !== "list"
    || pages.value.length < 1 || pages.value.length > 50 || !(page >= 0 && page < pages.value.length)
    || !(generation >= 0 && generation <= 3)) {
    return { reason: "書見台の本のタイトル・著者・ページ数・初期ページ・世代が対応範囲外" };
  }
  const text = pages.value.map(value => string(value) ?? string(fields(value, ["raw"])?.get("raw")));
  if (!text.every((value): value is string => value !== undefined && value.length <= 256)) {
    return { reason: "書見台のページは装飾・フィルターのない静的な文字列（各256文字まで）に対応" };
  }
  return { book: { facing, title, author, generation, pages: text, page }, keep: mode?.name === "keep" };
}

/**
 * The block entity of a lectern that holds a signed book. `page` is Java's `Page`. Bedrock's `page` is the spread, two pages each:
 * Java's `Page` divided by 2 (`poc/terrain-converter/saved-blocks.servers.test.ts`, #1131, #1265).
 */
export const lecternBlockEntity = ({title, author, generation, pages, page}: Omit<LecternBook, "facing">): NbtCompound => nbt.compound({
  id: nbt.string("Lectern"), hasBook: nbt.byte(1), page: nbt.int(Math.floor(page / 2)), totalPages: nbt.int(pages.length),
  book: nbt.compound({
    Name: nbt.string("minecraft:written_book"), Count: nbt.byte(1), Damage: nbt.short(0),
    tag: nbt.compound({
      title: nbt.string(title), author: nbt.string(author), generation: nbt.int(generation),
      pages: nbt.list("compound", pages.map(text => nbt.compound({
        text: nbt.string(JSON.stringify({ rawtext: [{ text }] })), photoname: nbt.string(""),
      }))),
    }),
  }),
});

export function buildLecternStructure(book: LecternBook): Uint8Array {
  return buildMcstructure({
    size: [1, 1, 1],
    blocks: [{
      pos: [0, 0, 0], name: "minecraft:lectern",
      states: { "minecraft:cardinal_direction": book.facing, powered_bit: false },
      blockEntity: lecternBlockEntity(book),
    }],
  });
}
