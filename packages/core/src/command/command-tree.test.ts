import { describe, expect, it } from "vitest";
import { ARGUMENT_PARSERS } from "./arguments.ts";
import { normalizeCommandTree, type CommandTreeNode } from "./command-tree.ts";
import { CommandParser } from "./parser.ts";

type Argument = NonNullable<CommandTreeNode["argument"]>;
type Properties = Record<string, unknown>;

// 左は 26.4、右は 26.3 の commands.json の同じ引数（docs/findings/09-コマンドの文法-Java-26-3/1007-26-4-commands-json.md）
const PAIRS: [Argument, string, Properties?][] = [
  [{ type: "minecraft:bool" }, "brigadier:bool"],
  [{ type: "minecraft:integer" }, "brigadier:integer"],
  [{ type: "minecraft:integer", min: 0, max: 255 }, "brigadier:integer", { min: 0, max: 255 }],
  [{ type: "minecraft:float", min: 0 }, "brigadier:float", { min: 0 }],
  [{ type: "minecraft:double" }, "brigadier:double"],
  [{ type: "minecraft:word" }, "brigadier:string", { type: "word" }],
  [{ type: "minecraft:quoted_string" }, "brigadier:string", { type: "phrase" }],
  [{ type: "minecraft:greedy_string" }, "brigadier:string", { type: "greedy" }],
  [{ type: "minecraft:entity", players_only: false, single_result: false }, "minecraft:entity", { amount: "multiple", type: "entities" }],
  [{ type: "minecraft:entity", players_only: true, single_result: true }, "minecraft:entity", { amount: "single", type: "players" }],
  [{ type: "minecraft:score_holder", multiple: true }, "minecraft:score_holder", { amount: "multiple" }],
  [{ type: "minecraft:score_holder", multiple: false }, "minecraft:score_holder", { amount: "single" }],
  [{ type: "minecraft:time", min: 1 }, "minecraft:time", { min: 1 }],
  [{ type: "minecraft:block_pos" }, "minecraft:block_pos"],
  [{ type: "minecraft:resource", registry: "minecraft:entity_type" }, "minecraft:resource", { registry: "minecraft:entity_type" }],
  [{ type: "minecraft:resource", registry: "minecraft:recipe" }, "minecraft:resource_key", { registry: "minecraft:recipe" }],
  [{ type: "minecraft:resource_or_tag", registry: "minecraft:worldgen/biome" }, "minecraft:resource_or_tag", { registry: "minecraft:worldgen/biome" }],
  [{ type: "minecraft:resource_or_tag", registry: "minecraft:worldgen/structure" }, "minecraft:resource_or_tag_key", { registry: "minecraft:worldgen/structure" }],
];

describe("normalizeCommandTree", () => {
  it.each(PAIRS)("reads the Java 26.4 argument %o as %s", (argument, parser, properties) => {
    expect(normalizeCommandTree({ type: "argument", argument, executable: true }))
      .toEqual({ type: "argument", parser, ...(properties && { properties }), executable: true });
    expect(ARGUMENT_PARSERS[parser]).toBeDefined();
  });

  it("returns an old tree as is and does not modify a new one", () => {
    const old: CommandTreeNode = { type: "root", children: { a: { type: "argument", parser: "brigadier:integer", properties: { min: 0 } } } };
    expect(normalizeCommandTree(old)).toBe(old);
    const current: CommandTreeNode = { type: "root", children: { a: { type: "argument", argument: { type: "minecraft:integer", min: 0 } } } };
    const before = JSON.stringify(current);
    expect(normalizeCommandTree(current)).toEqual(old);
    expect(JSON.stringify(current)).toBe(before);
  });
});

describe("CommandParser", () => {
  const root = (arg: (current: Argument, parser: string, properties?: Properties) => Partial<CommandTreeNode>): CommandTreeNode => {
    const node = (extra: Partial<CommandTreeNode>, rest: Partial<CommandTreeNode> = {}): CommandTreeNode => ({ type: "argument", ...extra, ...rest });
    const score = node(arg({ type: "minecraft:integer", min: 0 }, "brigadier:integer", { min: 0 }), { executable: true });
    const objective = node(arg({ type: "minecraft:objective" }, "minecraft:objective"), { children: { score } });
    return { type: "root", children: {
      say: { type: "literal", children: { text: node(arg({ type: "minecraft:greedy_string" }, "brigadier:string", { type: "greedy" }), { executable: true }) } },
      add: { type: "literal", children: { targets: node(arg({ type: "minecraft:score_holder", multiple: true }, "minecraft:score_holder", { amount: "multiple" }), { children: { objective } }) } },
      damage: { type: "literal", children: { target: node(arg({ type: "minecraft:entity", players_only: false, single_result: true }, "minecraft:entity", { type: "entities", amount: "single" }), { executable: true }) } },
      execute: { type: "literal", children: {
        as: { type: "literal", children: { targets: node(arg({ type: "minecraft:entity", players_only: false, single_result: false }, "minecraft:entity", { type: "entities", amount: "multiple" }), { redirect: ["execute"] }) } },
        run: { type: "literal" },
      } },
    } };
  };
  const old = new CommandParser(root((_current, parser, properties) => ({ parser, ...(properties && { properties }) })), { textFormat: "snbt" });
  const current = new CommandParser(root(argument => ({ argument })), { textFormat: "snbt" });

  it.each([
    ["say hello  world", true],
    ["add @a points 5", true],
    ["add @a points -1", false],
    ["execute as @e run damage @s", true],
    ["damage @e", false],
  ])("parses %s the same way in both layouts", (command, ok) => {
    const result = current.parse(command);
    expect(result.ok).toBe(ok);
    expect(result).toEqual(old.parse(command));
  });
});
