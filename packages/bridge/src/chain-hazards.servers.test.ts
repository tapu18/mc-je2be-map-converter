// #371: 静的な警告が読む引数の名前を、固定版 Java の本物の commands.json で確かめる（Node のテストは小さな木を使う）。
// サーバーは起動しない。文法の木はデータ生成のレポート（npm run setup:servers）にある。
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CommandParser, toCommandIR, type CommandIR } from "@je2be/core";
import { commandBlockWrite, parseCommandTree, stateAccesses } from "@je2be/converter";
import { paths } from "./paths.ts";

const parser = new CommandParser(parseCommandTree(readFileSync(paths.commandsReport, "utf8")), { textFormat: "snbt" });
const ir = (source: string): CommandIR => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw new Error(`${source}: ${parsed.error.message}`);
  return toCommandIR(source, parsed.nodes);
};
const accesses = (source: string) => {
  const out: string[] = [];
  const calls: string[] = [];
  stateAccesses(ir(source), (state, write, holder) => out.push(`${write ? "w" : "r"} ${state}${holder ? ` ${holder}` : ""}`), (id, tag) => calls.push(`${tag ? "#" : ""}${id}`));
  return { out: out.sort(), calls };
};

it.each([
  ["scoreboard players set #t s 1", ["w score s #t"]],
  ["scoreboard players add @a[tag=x] s 1", ["r tag x", "w score s"]],
  ["scoreboard players get #t s", ["r score s #t"]],
  ["scoreboard players operation #a s += #b t", ["r score t #b", "w score s #a"]],
  ["scoreboard objectives add s dummy", ["w score s"]],
  ["execute if score #a s = #b t run say hi", ["r score s #a", "r score t #b"]],
  ["execute unless score #a s matches 1 run say hi", ["r score s #a"]],
  ["execute store result score #a s run data get storage demo:x a", ["r storage demo:x", "w score s #a"]],
  ["execute store success storage demo:x b int 1 if entity @e[scores={k=1..}]", ["r score k", "w storage demo:x"]],
  ["execute if data storage demo:x a run tag @s add t", ["r storage demo:x", "w tag t"]],
  ["data modify storage demo:x a set from storage demo:y b", ["r storage demo:y", "w storage demo:x"]],
  ["data merge storage demo:x {a:1b}", ["w storage demo:x"]],
  ["data remove storage demo:x a", ["w storage demo:x"]],
  ["tag @s remove t", ["w tag t"]],
  ["return run scoreboard players set #r s 0", ["w score s #r"]],
] as const)("%s の読み書き", (source, expected) => {
  expect(accesses(source).out).toEqual([...expected].sort());
});

it("関数の呼び出しを返す", () => {
  expect(accesses("function demo:a").calls).toEqual(["demo:a"]);
  expect(accesses("execute if function #demo:t run say hi").calls).toEqual(["#demo:t"]);
});

it.each([
  ["data merge block ~ ~1 ~ {auto:1b}", true],
  ["data modify block 1 2 3 Command set value \"say hi\"", true],
  ["execute store result block 1 2 3 SuccessCount int 1 run say hi", true],
  ["setblock ~ ~1 ~ repeating_command_block{auto:1b}", true],
  ["fill 0 0 0 1 1 1 chain_command_block", true],
  ["data merge block ~ ~1 ~ {Text1:\"a\"}", false],
  ["setblock ~ ~1 ~ stone", false],
  ["fill 0 0 0 1 1 1 stone", false],
] as const)("%s はコマンドブロックを書き換えるか（位置は不明）: %s", (source, expected) => {
  expect(commandBlockWrite(ir(source), undefined, () => false) !== undefined).toBe(expected);
});

it("コマンドブロックの位置に解決できる座標は位置で判定する", () => {
  const at = (pos: number[]) => (box: { min: number[]; max: number[] }) => pos.every((v, i) => v >= box.min[i]! && v <= box.max[i]!);
  expect(commandBlockWrite(ir("setblock ~1 ~ ~ air"), [0, 0, 0], at([1, 0, 0]))).toBeDefined();
  expect(commandBlockWrite(ir("fill ~-2 ~ ~ ~2 ~ ~ air replace"), [0, 0, 0], at([1, 0, 0]))).toBeDefined();
  expect(commandBlockWrite(ir("clone 1 0 0 1 0 0 10 0 0"), [0, 0, 0], at([1, 0, 0]))).toMatch(/複製/);
  expect(commandBlockWrite(ir("clone 5 0 0 5 0 0 1 0 0"), [0, 0, 0], at([1, 0, 0]))).toMatch(/上書き/);
  expect(commandBlockWrite(ir("execute at @p run setblock ~1 ~ ~ air"), [0, 0, 0], at([1, 0, 0]))).toBeUndefined();
});
