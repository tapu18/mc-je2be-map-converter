import { expect, it } from "vitest";
import { executeCommand, RuntimeState } from "../runtime/command.ts";
import { deserializeCommandIR, serializeCommandIR } from "./ir-codec.ts";
import { normalizeCommandIR } from "./normalize-command.ts";
import { CommandParser, toCommandIR, type CommandTreeNode } from "./parser.ts";
import { unconvertedLine, unconvertedOutcomes } from "./unconverted-line.ts";

const literal = (children: Record<string, CommandTreeNode>): CommandTreeNode => ({ type: "literal", children });
const argument = (parser: string, rest: Partial<CommandTreeNode> = { executable: true }): CommandTreeNode => ({ type: "argument", parser, ...rest });
const score = (rest: Partial<CommandTreeNode>) => argument("minecraft:score_holder", { children: { objective: argument("minecraft:objective", rest) } });
const back = { redirect: ["execute"] };
const tree: CommandTreeNode = { type: "root", children: {
  give: literal({ targets: argument("minecraft:entity", { children: { item: argument("minecraft:item_stack") } }) }),
  scoreboard: literal({ players: literal({ get: literal({ target: score({ executable: true }) }) }) }),
  execute: literal({
    if: literal({
      data: literal({ entity: literal({ source: argument("minecraft:entity", { children: { path: argument("minecraft:nbt_path", back) } }) }) }),
      score: literal({ target: score({ children: { matches: literal({ range: argument("minecraft:int_range", back) }) } }) }),
    }),
    store: literal({ success: literal({ score: literal({ targets: score(back) }) }) }),
    run: { type: "literal" },
  }),
  return: literal({ run: { type: "literal" }, value: argument("brigadier:integer") }),
} };
const parser = new CommandParser(tree, { version: "1.20.4", textFormat: "json" });
const parse = (source: string) => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw new Error(`${source}: ${parsed.error.message}`);
  return toCommandIR(source, parsed.nodes);
};
const give = "give @s stick{HideFlags:1}", filter = "execute if data entity @s {Item:{tag:{a:1b}}} run";

it.each([
  [give, []],
  [`execute store success score #a r run ${give}`, ["store"]],
  [`${filter} return 1`, ["return"]],
  [`${filter} return run execute store success score #a r run scoreboard players get #a r`, ["store", "return"]],
])("keeps only the source of %s and what a later step uses of it (#1384)", (source, outcomes) => {
  const ir = parse(source);
  expect(normalizeCommandIR(ir, "1.20.4").ok).toBe(false);
  const line = unconvertedLine(ir, "1.20.4");
  expect(line.source).toBe(source);
  expect(line.command).toBeUndefined();
  expect([...unconvertedOutcomes(line)!]).toEqual(outcomes);
  const decoded = deserializeCommandIR(serializeCommandIR({ grammarVersion: "1.20.4", textFormat: "json", ir: line }));
  expect(decoded).toMatchObject({ ok: true, document: { ir: line } });
  expect(executeCommand(new RuntimeState(), line)).toEqual({ success: false, error: "unsupported execute step" });
  expect(unconvertedOutcomes(ir)).toBeUndefined();
});

it("keeps the return of a line whose command alone has no current form (#1384)", () => {
  const line = unconvertedLine(parse(`execute if score #a r matches 1 run return run ${give}`), "1.20.4");
  expect(line.context.map(step => step.kind)).toEqual(["if"]);
  expect(line.command?.name).toBe("return");
  expect(unconvertedOutcomes(line)).toBeUndefined();
  expect([...unconvertedOutcomes(line.command!.run!)!]).toEqual(["return"]);
});
