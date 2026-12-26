// Lists that hold values of different types in block and entity NBT (#1577), on both sides of the change that storage has
// (1.21.4 and 1.21.5, storage-mixed-lists.data.test.ts). The expected results are Java's own records of
// scenarios/datapack/nbt-mixed-lists.json. Stacks need the real host: BDS runs that scenario, and
// scenarios/convert/nbt-mixed-lists-1-21-4.json for the older version.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CommandParser, executeCommand, nbt, nbtToPlain, RuntimeState, setIrTextFormat, toCommandIR, type CommandTreeNode, type ExecutionHost, type NbtCompound } from "@je2be/core";
import type { EntityField } from "@je2be/core/host";
import { paths, repoRoot } from "./paths.ts";

const read = (suffix: string) => JSON.parse(readFileSync(join(repoRoot, `scenarios/datapack/nbt-mixed-lists${suffix}.json`), "utf8"));
const tree = JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode;
const { functions } = read("").datapack as { functions: Record<string, string[]> };

/** A chest and a marker that keep the NBT they are given. */
function world(version: string) {
  const textFormat = version === "1.21.4" ? "json" as const : "snbt" as const;
  const parser = new CommandParser(tree, { textFormat });
  const stack = (slot: number) => nbt.compound({ Slot: nbt.byte(slot), id: nbt.string("minecraft:stick"), components: nbt.compound({ "minecraft:custom_data": nbt.compound({}) }) });
  const chest = nbt.compound({ Items: nbt.list("compound", [stack(0), stack(1)]) });
  let data: NbtCompound = nbt.compound({});
  const host: ExecutionHost = {
    entities: () => [{ id: "m", type: "minecraft:marker", tags: ["mk"], position: [0, 0, 0], dimension: "minecraft:overworld", eyeHeight: 0, rotation: [0, 0] }],
    readBlock: () => undefined,
    blockNbtStore: () => ({ success: false, error: "not used" }),
    readBlockNbt: () => chest,
    editBlockNbt: (_dimension, _position, edit) => edit(chest),
    readEntityField: (_id, key: EntityField) => key === "data" ? { value: data } : {},
    writeEntityTransform: () => ({ success: false, error: "not used" }),
    writeEntityFields: (_id, update) => {
      if (update.data) data = update.data;
      return { success: true, result: 1 };
    },
  };
  const state = new RuntimeState(host);
  return { state, run: (line: string) => {
    const parsed = parser.parse(line);
    if (!parsed.ok) throw Error(`${line}: ${parsed.error.message}`);
    const ir = toCommandIR(line, parsed.nodes);
    setIrTextFormat(ir, textFormat);
    return executeCommand(state, ir);
  } };
}

describe.each([["1.21.4", ".java.1.21.4"], ["1.21.5", ".java.1.21.5"], ["26.3", ".java"]])("Java %s", (version, suffix) => {
  it.each(["block", "tool", "marker"])("matches the records of the %s", route => {
    const golden = read(suffix), { state, run } = world(version);
    expect(golden.java).toBe(version);
    run("scoreboard objectives add t dummy");
    run('data modify storage t:s word set value "x"');
    run("data modify storage t:s number set value 1");
    // Java 1.21.4 abandons the function of `_filter`; the core only fails the command (#1533). Its stacks also turn lists of
    // integers into arrays, which is up to the real host (scenarios/convert/item-number-lists-1-21-4, #1619), so only their lists of strings are compared.
    const old = version === "1.21.4", text = old && route !== "marker";
    const names = text ? [`${route}_text`] : [route, `${route}_text`, `${route}_again`, ...(old ? [] : [`${route}_filter`])];
    for (const line of names.flatMap(name => functions[`t:${name}`]!)) run(line);
    const mine = (holder: string) => holder.startsWith(`#${route}.${text ? "text_" : ""}`);
    const scores = Object.fromEntries(state.scores.trackedHolders().filter(mine).flatMap(holder => {
      const value = state.scores.get(holder, "t");
      return value === undefined ? [] : [[holder, value]];
    }));
    expect(scores).toEqual(Object.fromEntries(Object.entries(golden.state.scores.t).filter(([holder]) => mine(holder))));
    const stored = nbtToPlain(state.storage.get("t:o")) as Record<string, unknown>;
    expect(stored[route]).toEqual(Object.fromEntries(Object.entries(golden.state.storage["t:o"][route]).filter(([name]) => mine(`#${route}.${name}`))));
  });
});
