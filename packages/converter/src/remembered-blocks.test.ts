import { nbt, type NbtTag } from "@je2be/core";
import { expect, it } from "vitest";
import { movesFacings, savedFacings } from "./remembered-blocks.ts";

const button = (face: string, facing: string, name = "stone_button"): NbtTag => nbt.compound({
  Name: nbt.string(`minecraft:${name}`), Properties: nbt.compound({face: nbt.string(face), facing: nbt.string(facing), powered: nbt.string("false")}),
});
const plain = (name: string): NbtTag => nbt.compound({Name: nbt.string(`minecraft:${name}`)});

/** A section whose block `index` is the palette entry `cells[index]`, in the format since Java 1.16. */
function section(y: number, palette: NbtTag[], cells: Record<number, number>): NbtTag {
  const bits = Math.max(4, Math.ceil(Math.log2(palette.length))), perLong = Math.floor(64 / bits);
  const words = new BigInt64Array(Math.ceil(4096 / perLong));
  for (const [index, entry] of Object.entries(cells)) {
    const word = Math.floor(+index / perLong);
    words[word] = BigInt.asIntN(64, BigInt.asUintN(64, words[word]!) | BigInt(entry) << BigInt(+index % perLong * bits));
  }
  return nbt.compound({Y: nbt.byte(y), block_states: nbt.compound({palette: nbt.list("compound", palette as never), ...(palette.length > 1 && {data: {type: "longArray", value: words} as NbtTag})})});
}
const chunk = (x: number, z: number, ...sections: NbtTag[]) => nbt.compound({xPos: nbt.int(x), zPos: nbt.int(z), sections: nbt.list("compound", sections as never)});
const ids = new Set(["minecraft:stone_button"]);

it("lists the saved buttons on floors and ceilings with their facing (#1341)", () => {
  const found: number[] = [], at = (x: number, y: number, z: number) => y << 8 | z << 4 | x;
  savedFacings(chunk(-1, 2, section(-4, [plain("air"), button("floor", "south"), button("ceiling", "east"), button("wall", "east"), button("floor", "west", "oak_button")],
    {[at(0, 0, 0)]: 1, [at(15, 15, 15)]: 2, [at(1, 1, 1)]: 3, [at(2, 2, 2)]: 4})), ids, found);
  expect(found).toEqual([-16, -64, 32, 1, -1, -49, 47, 3]);
});

it("reads palettes whose indices do not divide 64 bits, and sections of one block", () => {
  const found: number[] = [];
  const palette = [plain("air"), ...Array.from({length: 19}, (_, i) => plain(`filler_${i}`)), button("floor", "north")];
  savedFacings(chunk(0, 0, section(0, palette, {11: 20, 12: 20, 13: 7})), ids, found);
  expect(found).toEqual([11, 0, 0, 0, 12, 0, 0, 0]);
  const all: number[] = [];
  savedFacings(chunk(0, 0, section(1, [button("floor", "west")], {})), ids, all);
  expect(all).toHaveLength(4 * 4096);
});

it("finds the commands that place or move a remembered block out of the runtime's sight", () => {
  for (const command of ["setblock 0 0 0 stone_button[face=floor]", "/setblock 0 0 0 minecraft:stone_button", "fill 0 0 0 1 1 1 stone_button", "clone 0 0 0 1 1 1 5 5 5",
    "execute as @a at @s run fill ~ ~ ~ ~ ~ ~ stone_button[face=ceiling]", "place template t:a"]) expect(movesFacings(command, ids), command).toBe(true);
  for (const command of ["setblock 0 0 0 air", "setblock 0 0 0 polished_blackstone_button", "fill 0 0 0 1 1 1 stone", "say setblock stone_button", "give @a stone_button"]) {
    expect(movesFacings(command, ids), command).toBe(false);
  }
});
