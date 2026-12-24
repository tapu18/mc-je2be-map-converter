// 計測用スクリプトの判定（#1307）。ワールドや文法の資材は使わず、必要な形の命令だけを組み立てる。
import { describe, expect, it } from "vitest";
import { CommandParser, toCommandIR, type CommandTreeNode } from "@je2be/core";
import type { ReportWarning } from "../packages/converter/src/convert-report.ts";
import { judge, siteOf, type Entity } from "./report-impact-probe.ts";

const argument = (parser: string, rest: object = {}) => ({ type: "argument", parser, ...rest });
const literal = (children?: object, executable = false) => ({ type: "literal", ...(children && { children }), ...(executable && { executable }) });
const holder = argument("minecraft:score_holder", { properties: { amount: "single" }, children: { objective: argument("minecraft:objective", { executable: true }) } });
const entities = (children?: object) => argument("minecraft:entity", { properties: { amount: "multiple", type: "entities" }, ...(children ? { children } : { executable: true }) });
const pos = (children?: object) => argument("minecraft:block_pos", children ? { children } : { executable: true });
const tree = { type: "root", children: {
  kill: literal({ targets: entities() }),
  tag: literal({ targets: entities({ add: literal({ name: argument("brigadier:string", { properties: { type: "word" }, executable: true }) }) }) }),
  particle: literal({ name: argument("minecraft:particle", { executable: true }) }),
  scoreboard: literal({ players: literal({ get: literal({ target: holder }), reset: literal({ targets: holder }) }) }),
  setblock: literal({ pos: pos({ block: argument("minecraft:block_state", { executable: true }) }) }),
  execute: literal({
    run: { type: "literal" },
    if: literal({ block: literal({ pos: pos({ block: argument("minecraft:block_predicate", { executable: true, redirect: ["execute"] }) }) }) }),
    store: literal({ success: literal({ score: literal({ targets: { ...holder, children: { objective: argument("minecraft:objective", { redirect: ["execute"] }) } } }) }) }),
  }),
} } as unknown as CommandTreeNode;
const parser = new CommandParser(tree, { textFormat: "snbt" });
const site = (id: string, source: string) => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw new Error(`${source}: ${JSON.stringify(parsed)}`);
  return siteOf(id, toCommandIR(source, parsed.nodes));
};
const warning = (part: Partial<ReportWarning>): ReportWarning => ({ code: "X", severity: "action", area: "datapack", where: "", message: "", remedy: "", ...part });
const line = (n: number) => `p data/a/function/f.mcfunction:${n}`;

describe("report impact probe (#1307)", () => {
  const cat = "00000001-0000-0002-0000-000300000004";
  const saved = new Map<string, Entity>([[cat, { type: "minecraft:cat", tags: ["guide"] }]]);
  const lost = warning({ severity: "caution", area: "entity", code: "ENTITY_STATE_UNSUPPORTED", what: `minecraft:cat（UUID ${cat}） の NoAI` });

  it("counts the lines that can select a saved entity by its tags", () => {
    const sites = [site(line(1), "kill @e[tag=guide]"), site(line(2), "kill @e[type=minecraft:cat,tag=guide]"), site(line(3), "kill @e[type=minecraft:pig,tag=guide]"), site(line(4), "kill @e[tag=!guide]"), site(line(5), "kill @e[type=minecraft:cat]")];
    expect(judge([lost], sites, saved)).toEqual([{ impact: "referenced", references: 2 }]);
  });

  it("does not call a target harmless when no reference is found", () => {
    expect(judge([lost], [], saved)).toEqual([{ impact: "unknown", references: 0 }]);
  });

  it("separates particles unless something reads their success", () => {
    const sites = [site(line(1), "particle minecraft:flame"), site(line(2), "execute store success score a t run particle minecraft:flame"), site(line(3), "scoreboard players get a t")];
    const warnings = [warning({ where: `${line(1)}（1〜5 文字目）` }), warning({ where: line(2) })];
    expect(judge(warnings, sites, saved)).toEqual([{ impact: "cosmetic", references: 0 }, { impact: "referenced", references: 1 }]);
    expect(judge(warnings.slice(0, 1), sites, saved, new Set([line(1)]))).toEqual([{ impact: "unknown", references: 0 }]);
  });

  it("finds readers of absolute block positions", () => {
    const sites = [site(line(1), "setblock 1 2 3 minecraft:stone"), site(line(2), "execute if block 1 2 3 minecraft:stone"), site(line(3), "execute if block 1 2 4 minecraft:stone")];
    expect(judge([warning({ where: line(1) })], sites, saved)).toEqual([{ impact: "referenced", references: 1 }]);
  });
});
