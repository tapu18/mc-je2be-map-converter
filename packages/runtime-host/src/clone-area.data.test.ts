import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { CommandParser, defaultExecutionContext, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { paths } from "../../bridge/src/paths.ts";
vi.mock("@minecraft/server", () => ({world: {}}));
import { refusedOverlap } from "./clone-area.ts";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const refused = (source: string, x = 0): boolean => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(parsed.error.message);
  return refusedOverlap(toCommandIR(source, parsed.nodes).command!, {...defaultExecutionContext, position: [x, 0, 0]}, source).refusedOverlap ?? false;
};

it("refuses a filtered or masked clone whose resolved areas share a block (#1587)", () => {
  for (const mode of ["masked", "masked normal", "filtered stone", "filtered stone normal"]) {
    expect([-3, -2, 0, 2, 3].map(to => refused(`clone 2 0 0 0 0 0 ${to} 0 0 ${mode}`)), mode).toEqual([false, true, true, true, false]);
    expect(refused(`clone 0 0 0 2 0 0 1 1 0 ${mode}`), mode).toBe(false);
    expect([3.9, 4].map(x => refused(`clone 1 0 0 3 0 0 ~ ~ ~ ${mode}`, x)), mode).toEqual([true, false]);
  }
  for (const mode of ["", "replace", "replace normal", "masked force", "masked move", "filtered stone force"]) expect(refused(`clone 0 0 0 2 0 0 1 0 0 ${mode}`.trim()), mode).toBe(false);
  expect(refused("fill 0 0 0 2 0 0 stone")).toBe(false);
});
