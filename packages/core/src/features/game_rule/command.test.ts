import { expect, it } from "vitest";
import { serializeCommandIR, deserializeCommandIR } from "../../command/ir-codec.ts";
import { toCommandIR, type ParsedNode } from "../../command/parser.ts";
import { evaluatesInRuntime, executeCommand, RuntimeState } from "../../runtime/command.ts";
import type { ExecutionHost } from "../../runtime/context.ts";

function parse(name: string, value?: boolean | number, grammarVersion = "26.3") {
  const source = `gamerule ${name}${value === undefined ? "" : ` ${value}`}`;
  const end = 9 + name.length;
  const nodes: ParsedNode[] = [{ kind: "literal", name: "gamerule", start: 0, end: 8 }, { kind: "literal", name, start: 9, end }];
  if (value !== undefined) nodes.push({ kind: "argument", name: "value", start: end + 1, end: source.length,
    ...(typeof value === "boolean" ? { parser: "brigadier:bool", value: { kind: "bool", value } } : { parser: "brigadier:integer", value: { kind: "number", value } }) });
  const decoded = deserializeCommandIR(serializeCommandIR({ grammarVersion, textFormat: "snbt", ir: toCommandIR(source, nodes) }));
  if (!decoded.ok) throw new Error("invalid IR");
  return decoded.document.ir;
}

function setup() {
  const rules: Record<string, boolean | number> = { keepInventory: false, spawnRadius: 5 };
  const host = { entities: () => [], gameRule: (name: string) => rules[name], runNative: (command: { nodes: ParsedNode[] }) => {
    rules.keepInventory = (command.nodes[1]!.value as { value: boolean }).value;
    return { success: true, result: 1 };
  } } as unknown as ExecutionHost;
  const state = new RuntimeState(host);
  return { rules, run: (...args: Parameters<typeof parse>) => executeCommand(state, parse(...args)) };
}

it("answers queries with the BE value", () => {
  const { run } = setup();
  expect(run("keep_inventory")).toEqual({ success: true, result: 0 });
  expect(run("minecraft:respawn_radius")).toEqual({ success: true, result: 5 });
  // Neither the Script API nor a BE command can read these.
  for (const name of ["locator_bar", "spread_vines"]) expect(evaluatesInRuntime(parse(name)), name).toBe(false);
});

it("returns Java's result for a delegated setting, and fails an unchanged one since 26.3", () => {
  const { run, rules } = setup();
  expect(run("keep_inventory", true)).toEqual({ success: true, result: 1 });
  expect(rules.keepInventory).toBe(true);
  expect(run("keep_inventory", true)).toMatchObject({ success: false });
  expect(run("keep_inventory", true, "26.2")).toEqual({ success: true, result: 1 });
  expect(run("keep_inventory", false)).toEqual({ success: true, result: 0 });
});

it("accepts settings without a BE rule only when they do not affect progress", () => {
  const { run } = setup();
  expect(run("spread_vines", false)).toEqual({ success: true, result: 0 });
  expect(run("max_entity_cramming", 64)).toEqual({ success: true, result: 64 });
  for (const name of ["spawner_blocks_work", "allow_entering_nether_using_portals", "spawn_monsters"]) expect(evaluatesInRuntime(parse(name, false)), name).toBe(false);
});
