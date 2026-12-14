import { expect, it } from "vitest";
import { CommandParser, type CommandTreeNode } from "../../command/parser.ts";
import { expandMacro } from "../../command/macro-arguments.ts";
import { compileMacroTemplate } from "../../command/macro-template.ts";
import { rewriteCommand } from "../../command/rewrite.ts";
import { rewriteRuntimeNative } from "../../command/runtime-native.ts";
import { MappingLookup } from "../../mappings/mappings.ts";
import { nbt } from "../../nbt/nbt.ts";

const action: CommandTreeNode = { type: "literal", children: { targets: { type: "argument", parser: "minecraft:entity", children: {
  "*": { type: "literal", executable: true },
  recipe: { type: "argument", parser: "minecraft:resource_key", properties: { registry: "minecraft:recipe" }, executable: true },
} } } };
const ctx = {
  parser: new CommandParser({ type: "root", children: { recipe: { type: "literal", children: { give: action, take: action } } } }, { version: "26.3", textFormat: "snbt" }),
  mappings: new MappingLookup({ schemaVersion: 1, source: { repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {} }, blocks: [], items: [] }),
  blockDefaults: () => undefined,
};
const rw = (source: string) => rewriteCommand(source, ctx);

it("keeps vanilla recipes and *, with a warning about the result", () => {
  expect(rw("recipe give @a[distance=..3] minecraft:stick")).toMatchObject({ command: "recipe give @a[r=3] minecraft:stick", issues: [{ severity: "warning", message: expect.stringContaining("同じ ID のレシピがなければ") }] });
  expect(rw("recipe take @s stick")).toMatchObject({ command: "recipe take @s minecraft:stick", issues: [{ severity: "warning" }] });
  expect(rw("recipe take @a *")).toMatchObject({ command: "recipe take @a *", issues: [{ severity: "warning", message: expect.stringContaining("*") }] });
});

it("rejects recipes BE cannot have", () => {
  expect(rw("recipe give @a demo:plate")).toMatchObject({ status: "unsupported", issues: [{ message: expect.stringMatching(/^recipe give demo:plate: データパックのレシピ/) }] });
  expect(rw("recipe take @a demo:plate")).toMatchObject({ status: "unsupported", issues: [{ message: expect.stringMatching(/^recipe take demo:plate: データパックのレシピ/) }] });
  expect(rw("recipe give @a minecraft:brewing/potion")).toMatchObject({ status: "unsupported" });
});

it("runs macro lines for a vanilla recipe and rejects a data pack recipe", () => {
  const run = (line: string, id: string) => {
    const template = compileMacroTemplate(ctx.parser, line, "26.3");
    if (!template.ok) throw Error(template.reason);
    const expanded = expandMacro(template.ir, nbt.compound({ id: nbt.string(id) }));
    return expanded.ok ? rewriteRuntimeNative(expanded.ir.command!, expanded.ir.source) : expanded;
  };
  expect(run("$recipe give @a $(id)", "stick")).toMatchObject({ status: "rewritten", command: "recipe give @a minecraft:stick" });
  expect(run("$recipe give @a demo:$(id)", "plate")).toMatchObject({ status: "unsupported", issues: [{ message: expect.stringContaining("recipe give demo:plate") }] });
  // `*` would take the grammar's other path.
  expect(run("$recipe give @a $(id)", "*")).toMatchObject({ ok: false });
});
