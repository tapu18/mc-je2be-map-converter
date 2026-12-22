import { expect, it } from "vitest";
import { readNbt, type NbtTag } from "../../nbt/nbt.ts";
import { buildLecternStructure } from "./placement.ts";

const get = (tag: NbtTag, ...path: string[]): NbtTag | undefined =>
  path.reduce<NbtTag | undefined>((cur, key) => cur?.type === "compound" ? cur.value.get(key) : undefined, tag);

it("writes Java's Page as Bedrock's spread, two pages each (#1131)", () => {
  const book = { facing: "east", title: "T", author: "A", generation: 0, pages: ["1", "2", "3", "4"] };
  const spreads = [0, 1, 2, 3].map(page => {
    const { tag } = readNbt(buildLecternStructure({ ...book, page }), "bedrock");
    return get(tag, "structure", "palette", "default", "block_position_data", "0", "block_entity_data", "page")?.value;
  });
  expect(spreads).toEqual([0, 0, 1, 1]);
});
