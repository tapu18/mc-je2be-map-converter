import { expect, it } from "vitest";
import { readNbtPath } from "../command/arguments.ts";
import { StringReader } from "../command/reader.ts";
import { parseSnbt } from "../command/snbt.ts";
import { getNbtPath } from "./nbt-path.ts";
import { copyPlainNbt, ensureNbtPath, insertNbtPath, nbtOrigin, numberListsToArrays, removeNbtPath, setNbtOrigin, setNbtPath } from "./nbt-mutation.ts";

const path = (s: string) => readNbtPath(new StringReader(s));
it("turns lists of bytes, ints and longs into arrays at any depth, as Java 1.20.5 to 1.21.4 load custom_data", () => {
  for (const [from, to] of [
    ["{l:[1,2],b:[1b],n:[1L]}", "{l:[I;1,2],b:[B;1b],n:[L;1L]}"], ["{l:[[1],[2]],o:[{l:[1b]}]}", "{l:[[I;1],[I;2]],o:[{l:[B;1b]}]}"],
    ['{e:[],s:[1s],f:[1f],d:[1d],t:["a"],a:[I;],i:1}', '{e:[],s:[1s],f:[1f],d:[1d],t:["a"],a:[I;],i:1}'],
    // Saved by Java 1.20.5 and 1.21.4 for `[[1b],[]]`.
    ["{l:[[1b],[]]}", '{l:[{"":[B;1b]},{"":[]}]}'],
  ] as const) {
    const source = parseSnbt(from);
    expect(numberListsToArrays(source), from).toEqual(parseSnbt(to));
    expect(source).toEqual(parseSnbt(from));
  }
});
it("creates compound paths and copies inserted values", () => {
  const root = parseSnbt('{}');
  const value = parseSnbt('{x:1}');
  expect(setNbtPath(root, path('a.b'), value)).toBe(1);
  expect(getNbtPath(root, path('a.b'))).toEqual([value]);
  expect(getNbtPath(root, path('a.b'))[0]).not.toBe(value);
});
it("removes all filtered list elements without shifting later matches", () => {
  const root = parseSnbt('{list:[{id:1},{id:2},{id:1}]}');
  expect(removeNbtPath(root, path('list[{id:1}]'))).toBe(2);
  expect(root).toEqual(parseSnbt('{list:[{id:2}]}'));
});
it("counts only changed values and creates intermediate lists before a missing index", () => {
  const root = parseSnbt('{a:1,list:[{id:1},{id:1}]}');
  expect(setNbtPath(root, path('a'), parseSnbt('1'))).toBe(0);
  expect(setNbtPath(root, path('list[{id:1}].id'), parseSnbt('1'))).toBe(0);
  expect(setNbtPath(root, path('list[{id:1}].id'), parseSnbt('2'))).toBe(2);
  expect(setNbtPath(root, path('missing.list[0].x'), parseSnbt('2'))).toBe(0);
  expect(getNbtPath(root, path('missing.list'))).toEqual([parseSnbt('[]')]);
  expect(setNbtPath(root, path('empty'), parseSnbt('{}'))).toBe(1);
});
it("inserts copies into lists at positive and negative positions", () => {
  const root = parseSnbt('{list:[{id:1},{id:2}]}');
  const value = parseSnbt('{id:3}');
  expect(insertNbtPath(root, path('list'), 1, [value])).toBe(1);
  expect(insertNbtPath(root, path('list'), -1, [parseSnbt('{id:4}')])).toBe(1);
  expect(root).toEqual(parseSnbt('{list:[{id:1},{id:3},{id:2},{id:4}]}'));
  expect(getNbtPath(root, path('list[1]'))[0]).not.toBe(value);
  expect(insertNbtPath(root, path('list'), 9, [value])).toBe(0);
});
// Recorded on Java 26.3 for container items (#889, scenarios/datapack/container-nbt.json).
it("creates what a path needs, as Java does", () => {
  const set = (source: string, at: string, value: string) => {
    const root = parseSnbt(source);
    return [setNbtPath(root, path(at), parseSnbt(value)), root];
  };
  // An unmatched element filter in the middle of a path appends its own pattern.
  expect(set('{l:[{id:"a"}]}', 'l[{id:"b"}].n', "4")).toEqual([1, parseSnbt('{l:[{id:"a"},{id:"b",n:4}]}')]);
  expect(set('{l:[{id:"a"}]}', 'l[{id:"b"}]', "{n:4}")).toEqual([0, parseSnbt('{l:[{id:"a"}]}')]);
  // `[]` fills an empty list with one element; an index never does.
  expect(set("{}", "l[].n", "4")).toEqual([1, parseSnbt("{l:[{n:4}]}")]);
  expect(set("{}", "l[]", "4")).toEqual([1, parseSnbt("{l:[4]}")]);
  expect(set("{l:[]}", "l[0].n", "4")).toEqual([0, parseSnbt("{l:[]}")]);
  expect(set("{}", "r{a:1}.b", "4")).toEqual([1, parseSnbt("{r:{a:1,b:4}}")]);
  const root = parseSnbt("{l:[{q:2}]}");
  expect(ensureNbtPath(root, path("l[{q:1}]"), parseSnbt("{}"))).toEqual([parseSnbt("{q:1}")]);
  expect(root).toEqual(parseSnbt("{l:[{q:2},{q:1}]}"));
});
// Recorded on Java 26.3 (#1535, scenarios/datapack/storage-filter-paths.json).
it("assigns and removes through a final filter as Java does", () => {
  const set = (source: string, at: string, value: string) => {
    const root = parseSnbt(source);
    return [setNbtPath(root, path(at), parseSnbt(value)), root];
  };
  expect(set("{l:[]}", "l[{a:1}]", "5")).toEqual([1, parseSnbt("{l:[5]}")]);
  expect(set("{b:1}", "l[{a:1}]", "5")).toEqual([1, parseSnbt("{b:1,l:[5]}")]);
  expect(set("{b:1}", "z{a:1}", "{a:2}")).toEqual([0, parseSnbt("{b:1}")]);
  expect(set("{b:1}", "y.z{a:1}", "{a:2}")).toEqual([0, parseSnbt("{b:1,y:{}}")]);
  expect(set("{z:{a:1,b:1}}", "z{a:1}", "{a:2}")).toEqual([1, parseSnbt("{z:{a:2}}")]);
  expect(set("{b:1}", "{}", "{a:2}")).toEqual([0, parseSnbt("{b:1}")]);
  const root = parseSnbt("{b:1,z:{a:1}}");
  expect(removeNbtPath(root, path("{}"))).toBe(0);
  expect(removeNbtPath(root, path("{b:1}"))).toBe(0);
  expect(removeNbtPath(root, path("z{a:1}"))).toBe(1);
  expect(root).toEqual(parseSnbt("{b:1}"));
});
it("keeps the origin of an item through copies, but not in storage", () => {
  const item = parseSnbt('{id:"a",components:{x:1}}'), stack = {};
  setNbtOrigin(item, stack);
  const list = parseSnbt("{l:[]}");
  insertNbtPath(list, path("l"), 0, [item]);
  const moved = getNbtPath(list, path("l[0]"))[0]!;
  expect(nbtOrigin(moved)).toBe(stack);
  expect(nbtOrigin(copyPlainNbt(moved))).toBeUndefined();
  expect(copyPlainNbt(moved)).toEqual(item);
});
// Recorded on Java 26.3 (#1534, scenarios/datapack/storage-arrays.json).
it("edits the elements of numeric arrays like those of a list", () => {
  const root = parseSnbt("{a:[I;1,2],b:[B;1b],l:[L;1L]}");
  expect(getNbtPath(root, path("a[]"))).toEqual([parseSnbt("1"), parseSnbt("2")]);
  expect(insertNbtPath(root, path("a"), 1, [parseSnbt("5L"), parseSnbt('"x"'), parseSnbt("-1.5d")])).toBe(1);
  expect(insertNbtPath(root, path("b"), -1, [parseSnbt("300"), parseSnbt("10000000000.0d")])).toBe(1);
  expect(insertNbtPath(root, path("l"), -1, [parseSnbt("-1.5f"), parseSnbt("-1.5d"), parseSnbt("10000000000000000000.0d")])).toBe(1);
  expect(root).toEqual(parseSnbt("{a:[I;1,5,-2,2],b:[B;1b,44b,-1b],l:[L;1L,-1L,-2L,9223372036854775807L]}"));
  expect(removeNbtPath(root, path("a[1]"))).toBe(1);
  expect(setNbtPath(root, path("a[-1]"), parseSnbt("9"))).toBe(1);
  expect(setNbtPath(root, path("a[0]"), parseSnbt('"x"'))).toBe(0);
  expect(getNbtPath(root, path("a"))).toEqual([parseSnbt("[I;1,-2,9]")]);
});
it("fills a numeric array as Java does, comparing before it converts and clearing it for a value that is no number", () => {
  const fill = (source: string, value: string) => {
    const root = parseSnbt(source);
    return [setNbtPath(root, path("a[]"), parseSnbt(value)), root];
  };
  expect(fill("{a:[I;1,1]}", "1")).toEqual([0, parseSnbt("{a:[I;1,1]}")]);
  expect(fill("{a:[I;1,1]}", "1b")).toEqual([2, parseSnbt("{a:[I;1,1]}")]);
  expect(fill("{a:[I;1,2]}", '"x"')).toEqual([0, parseSnbt("{a:[I;]}")]);
  expect(fill("{a:[I;]}", '"x"')).toEqual([1, parseSnbt("{a:[I;]}")]);
});
