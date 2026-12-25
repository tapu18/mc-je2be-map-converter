import { expect, it } from "vitest";
import { parseSnbt } from "../../command/snbt.ts";
import type { NbtCompound } from "../../nbt/nbt.ts";
import { equalNbt } from "../../runtime/nbt-mutation.ts";
import { joinLore, splitLore, type RawLore } from "./lore-data.ts";

const data = (snbt: string) => parseSnbt(snbt) as NbtCompound;
/** Bedrock returns every line as a raw message. */
const saved = (lines: (RawLore | string)[]): RawLore[] => lines.map(line => typeof line === "string" ? {text: line} : line);
/** Bedrock wraps every line once more before it measures it. */
const size = (line: RawLore | string) => JSON.stringify({rawtext: [line]}).length + 1;

it.each([[[]], [["Opens the gate"]], [["first", "last"]], [[""]], [["x".repeat(1000)]], [["x".repeat(900)]], [[{rawtext: [{text: "a"}, {translate: "item.apple.name"}]}]]])(
  "keeps data beside the lore %# and gives the lore back", lines => {
    for (const snbt of ['{"minecraft:custom_data":{id:"引用\\" \\\\ %s 😀",n:7s}}', `{"minecraft:custom_data":{long:"${"😀\\\"".repeat(900)}"}}`]) {
      const stored = joinLore(lines, data(snbt));
      for (const line of stored) if (typeof line !== "string") expect(size(line)).toBeLessThanOrEqual(1000);
      const read = splitLore(saved(stored));
      expect(equalNbt(read.components, data(snbt))).toBe(true);
      expect(read.lines).toEqual(lines);
      expect(joinLore(read.lines, data("{}"))).toEqual(lines);
    }
  });

it("adds a line only without lore or room", () => {
  const components = data('{"minecraft:custom_data":{a:1b}}');
  expect(joinLore([], components)).toHaveLength(1);
  expect(joinLore(["first", "last"], components)).toHaveLength(2);
  expect(joinLore(["x".repeat(1000)], components)).toHaveLength(2);
});

it("writes equal data as equal text, whatever the order of its keys", () => {
  const line = (snbt: string) => joinLore(["a"], data(snbt));
  expect(line("{b:{y:1,x:[{d:1,c:2}]},a:2}")).toEqual(line("{a:2,b:{x:[{c:2,d:1}],y:1}}"));
  expect(line("{a:[1,2]}")).not.toEqual(line("{a:[2,1]}"));
  expect(line("{a:1}")).not.toEqual(line("{a:1b}"));
});

it("names the limit when the data does not fit", () => {
  expect(() => joinLore([], data(`{a:"${"x".repeat(100_000)}"}`))).toThrow("more than Bedrock's 100");
});
