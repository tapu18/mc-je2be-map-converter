import { expect, it } from "vitest";
import { localPathRemover } from "./local-paths.ts";

it("Windows のパスを、区切り・大文字小文字の違いによらず除く", () => {
  const clean = localPathRemover(["C:\\Users\\本名 (1)\\maps", "C:\\Users\\本名 (1)", "C:\\"]);
  expect(clean({ a: ["open 'C:\\Users\\本名 (1)\\maps\\w\\level.dat'", "c:/users/本名 (1)/x.ts(1,2)"], b: "読めないC:\\Users\\本名 (1)\\mapsを", n: 1, u: null }))
    .toEqual({ a: ["open 'w\\level.dat'", "x.ts(1,2)"], b: "読めない.を", n: 1, u: null });
  // JSON の文字列がさらに文字列に入った形
  expect(clean(JSON.stringify("C:\\Users\\本名 (1)\\maps\\w"))).toBe('"w"');
});

it("POSIX のパスを除き、ルートと名前の続きは変えない", () => {
  const clean = localPathRemover(["/home/user", "/home/user/maps", "/tmp", "/"]);
  expect(clean("Error: /home/user/maps/w/a.dat、/home/user/b、/home/user")).toBe("Error: w/a.dat、b、.");
  for (const text of ["function demo:a/tmp/b", "/home/user2/x", "say 1/2", "/give @a stone"]) expect(clean(text)).toBe(text);
});
