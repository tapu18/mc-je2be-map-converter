import { expect, it } from "vitest";
import { readFunctionLines } from "./mcfunction-lines.ts";

// Cases mirror packages/bridge/src/mcfunction-continuation.servers.test.ts, measured on Java 26.3 and 1.20.4.
const text = (source: string) => {
  const result = readFunctionLines(source);
  if (!result.ok) throw Error(result.reason);
  return result.lines.map(line => line.text);
};

it("keeps spaces before the backslash and trims the continued line, including tabs and trailing blanks", () => {
  expect(text('say "a  \\\n\t  b"\n')).toEqual(['say "a  b"']);
  expect(text('say "a\\ \t\n b"\n')).toEqual(['say "ab"']);
  expect(text("scoreboard players \\\n  set \\\n  multi lc 3\n")).toEqual(["scoreboard players set multi lc 3"]);
});

it("appends comment lines as text and ends the continuation at an empty line", () => {
  expect(text('say "a\\\n# c\\\nb"\n')).toEqual(['say "a# cb"']);
  expect(text("# head \\\nsay 1\nsay 2\n")).toEqual(["# head say 1", "say 2"]);
  expect(text("say 1\\\n\nsay 2\n")).toEqual(["say 1", "say 2"]);
});

it("decides macro lines by the joined text", () => {
  expect(text('$say "$(v) \\\n  x"\n')).toEqual(['$say "$(v) x"']);
  expect(text('$say "$(\\\nv)"\n')).toEqual(['$say "$(v)"']);
  expect(text('say "a\\\n$(v)"\n')).toEqual(['say "a$(v)"']);
});

it("numbers logical lines by their first physical line across CRLF, CR and LF", () => {
  const result = readFunctionLines("  say \\\r\n a\r\n\r\nsay\\\rb\nsay c");
  expect(result).toEqual({ok: true, lines: [
    {text: "say a", line: 1, indent: 2}, {text: "", line: 3, indent: 0}, {text: "sayb", line: 4, indent: 0}, {text: "say c", line: 6, indent: 0},
  ]});
});

it("ends a line at its line break before Java 1.20.2 (#1668)", () => {
  expect(readFunctionLines(" say a\\ \n b\nsay 2\\", false)).toEqual({ok: true, lines: [
    {text: "say a\\", line: 1, indent: 1}, {text: "b", line: 2, indent: 1}, {text: "say 2\\", line: 3, indent: 0},
  ]});
});

it("rejects a continuation on the last line unless a blank line follows", () => {
  expect(readFunctionLines("say 1\nsay 2\\\n")).toEqual({ok: false, line: 2, reason: "line continuation at end of file"});
  expect(readFunctionLines("say 2\\")).toEqual({ok: false, line: 1, reason: "line continuation at end of file"});
  expect(text("say 2\\\n\n")).toEqual(["say 2"]);
  expect(readFunctionLines("")).toEqual({ok: true, lines: []});
});
