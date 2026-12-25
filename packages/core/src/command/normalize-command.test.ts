import { expect, it } from "vitest";
import { normalizeCommandIR } from "./normalize-command.ts";
import { CommandParser, toCommandIR, type CommandTreeNode } from "./parser.ts";

const literal = (children: Record<string, CommandTreeNode>): CommandTreeNode => ({ type: "literal", children });
const argument = (parser: string, children?: Record<string, CommandTreeNode>): CommandTreeNode =>
  children ? { type: "argument", parser, children } : { type: "argument", parser, executable: true };

// Java 1.21.1 と 26.3 の生成文法から、このテストで通る経路を使う。
function grammar(current: boolean): CommandTreeNode {
  return { type: "root", children: {
    execute: literal({ if: literal({ items: literal({ block: literal({
      [current ? "source" : "pos"]: argument("minecraft:block_pos", {
        slots: argument(current ? "minecraft:slot_source" : "minecraft:item_slots", {
          item_predicate: { ...argument("minecraft:item_predicate"), redirect: ["execute"] },
        }),
      }),
    }) }) }), run: { type: "literal" } }),
    time: literal({ set: literal(current ? { timemarker: argument("minecraft:resource_location") } : { noon: { type: "literal", executable: true } }) }),
    worldborder: literal({ warning: literal({ time: literal({ time: argument(current ? "minecraft:time" : "brigadier:integer") }) }) }),
    schedule: literal({ clear: literal({ function: current ? argument("minecraft:resource_location") : {
      ...argument("brigadier:string"), properties: { type: "greedy" },
    } }) }),
  } };
}

function parse(source: string, current: boolean) {
  const result = new CommandParser(grammar(current), { textFormat: current ? "snbt" : "json" }).parse(source);
  if (!result.ok) throw result.error;
  return toCommandIR(source, result.nodes);
}

it("composes the 26.1 and 26.3 boundaries on an IR parsed with the Java 1.21.1 grammar", () => {
  const command = "execute if items block 1 2 3 container.0 minecraft:stone run time set noon";
  const old = parse(command, false);
  const current = parse(command, true);
  expect(normalizeCommandIR(old, "1.21.1")).toEqual({ ok: true, ir: current });
  expect(old).not.toEqual(current);
  expect(normalizeCommandIR(current, "26.3")).toEqual({ ok: true, ir: current });
});

it("reports a legacy clear name and an overflowing border time at their original offsets", () => {
  const clear = "schedule clear foo";
  expect(normalizeCommandIR(parse(clear, false), "26.2")).toMatchObject({
    ok: false, reason: expect.stringContaining("26.2 → 26.3"), start: 15, end: clear.length,
  });
  expect(normalizeCommandIR(parse(clear, true), "26.3").ok).toBe(true);

  for (const seconds of [107374182, 107374183]) {
    const time = `worldborder warning time ${seconds}`;
    expect(normalizeCommandIR(parse(time, false), "1.21.10")).toMatchObject({
      ok: false, reason: expect.stringContaining("1.21.10 → 1.21.11"), start: 25, end: time.length,
    });
  }
  expect(normalizeCommandIR(parse("worldborder warning time 107374176", false), "1.21.10")).toMatchObject({
    ok: true, ir: { command: { nodes: [expect.anything(), expect.anything(), { value: { kind: "time", ticks: 2_147_483_520 } }] } },
  });
});

it("renames the chain block at the 1.21.9 boundary, in conditions and in nested commands", () => {
  const block = (kind: string): CommandTreeNode => literal({ block: literal({ pos: argument("minecraft:block_pos", { block: argument(kind) }) }) });
  const predicate = block("minecraft:block_predicate").children!.block!;
  predicate.children!.pos!.children!.block!.redirect = ["execute"];
  const parser = new CommandParser({ type: "root", children: {
    execute: literal({ if: literal({ block: predicate }), unless: literal({ block: predicate }), run: { type: "literal" } }),
    return: literal({ run: { type: "literal" } }),
    setblock: literal({ pos: argument("minecraft:block_pos", { block: argument("minecraft:block_state") }) }),
  } }, { textFormat: "json" });
  const read = (source: string) => {
    const result = parser.parse(source);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    return toCommandIR(source, result.nodes);
  };
  const ids = (source: string, version: string) => {
    const result = normalizeCommandIR(read(source), version);
    return [...JSON.stringify(result).matchAll(/"kind":"block","id":"([^"]+)"/g)].map(match => match[1]);
  };
  const line = "execute if block ~ ~ ~ minecraft:chain[axis=x] unless block ~ ~ ~ chain run return run setblock ~ ~ ~ minecraft:chain[axis=y]";
  expect(ids(line, "1.20.4")).toEqual(Array(3).fill("minecraft:iron_chain"));
  expect(ids(line, "1.21.8")).toEqual(Array(3).fill("minecraft:iron_chain"));
  // Java 1.21.9 has no such block, and a tag keeps its own name.
  expect(ids(line, "1.21.9")).toEqual(Array(3).fill("minecraft:chain"));
  expect(ids("execute if block ~ ~ ~ #minecraft:chain", "1.20.4")).toEqual(["minecraft:chain"]);
});

it("renames the chain block in entity NBT at the 1.21.9 boundary (#1545)", () => {
  const target = (children: Record<string, CommandTreeNode>) => literal({ entity: literal({ target: argument("minecraft:entity", children) }), storage: literal({ target: argument("minecraft:resource_location", children) }) });
  const path = argument("minecraft:nbt_path");
  const parser = new CommandParser({ type: "root", children: {
    execute: literal({ if: literal({ data: target({ path: { ...path, redirect: ["execute"] } }), entity: literal({ entities: { ...argument("minecraft:entity"), redirect: ["execute"] } }) }), run: { type: "literal" } }),
    summon: literal({ entity: argument("minecraft:resource", { pos: argument("minecraft:vec3", { nbt: argument("minecraft:nbt_compound_tag") }) }) }),
    data: literal({ merge: target({ nbt: argument("minecraft:nbt_compound_tag") }), modify: target({ targetPath: argument("minecraft:nbt_path", { set: literal({ value: literal({ value: argument("minecraft:nbt_tag") }) }) }) }) }),
    kill: literal({ targets: argument("minecraft:entity") }),
  } }, { textFormat: "json" });
  const names = (source: string, version = "1.20.4") => {
    const parsed = parser.parse(source);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
    const result = normalizeCommandIR(toCommandIR(source, parsed.nodes), version, id => id === "minecraft:iron_chain" ? { axis: "y" } : undefined);
    if (!result.ok) throw new Error(result.reason);
    const { source: _, ...ir } = result.ir;
    return [...JSON.stringify(ir, (_key, value) => value instanceof Map ? Object.fromEntries(value) : value).matchAll(/"(?:minecraft:)?(?:iron_)?chain"/g)].map(([name]) => name.slice(1, -1));
  };
  const block = '{Name:"minecraft:chain"}', renamed = ["minecraft:iron_chain"];
  for (const source of [
    `summon falling_block ~ ~ ~ {BlockState:${block}}`,
    'summon falling_block ~ ~ ~ {BlockState:{Name:"chain"}}',
    `summon block_display ~ ~ ~ {block_state:${block}}`,
    `data merge entity @s {block_state:${block}}`,
    `data modify entity @s block_state set value ${block}`,
    `execute if data entity @s {block_state:${block}} run kill @s`,
    `kill @e[nbt={BlockState:${block}}]`,
    `execute if entity @e[nbt={BlockState:${block}}] run kill @s`,
  ]) {
    expect(names(source), source).toEqual(renamed);
    expect(names(source, "1.21.8"), source).toEqual(renamed);
    expect(names(source, "1.21.9"), source).not.toContain("minecraft:iron_chain");
  }
  // Java saves the namespace, so this condition matches nothing. Storage and custom data keep what the map wrote.
  expect(names('kill @e[nbt={BlockState:{Name:"chain"}}]')).toEqual(["chain"]);
  expect(names(`data merge storage a:b {block_state:${block}}`)).toEqual(["minecraft:chain"]);
  expect(names(`data modify storage a:b block_state set value ${block}`)).toEqual(["minecraft:chain"]);
  expect(names(`summon marker ~ ~ ~ {data:{block_state:${block}}}`)).toEqual(["minecraft:chain"]);
});
