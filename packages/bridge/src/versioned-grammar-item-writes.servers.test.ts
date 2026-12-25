import { expect, it } from "vitest";
import { CommandParser, normalize1_20_5ItemsAndText, parseSnbt, toCommandIR, type ArgumentValue, type CommandIR, type NbtTag } from "@je2be/core";
import { javaGrammarSources, loadGrammarTree, setupJavaGrammar } from "@je2be/converter";
import { JavaServer } from "./java.ts";

/** Writes into the item `tag` of Java 1.20.4 (#1418), each on fresh entities. `$` is the stack's path. */
const item = "entity @e[type=item,tag=t,limit=1] Item", frame = "entity @e[type=glow_item_frame,tag=f,limit=1] Item";
const chest = "block 2 -60 2 Items[{Slot:0b}]", stand = "entity @e[type=armor_stand,tag=a,limit=1] HandItems[0]";
const marker = "entity @e[type=marker,tag=m,limit=1]";
const CASES: Record<string, string[]> = {
  "set a custom value": [`data modify ${item}.tag.key set value "x"`],
  "set the same custom value": [`data modify ${item}.tag.old set value 2b`, `data modify ${item}.tag.old set value 2b`],
  "set below a missing key": [`data modify ${item}.tag.a.b set value [1,2]`, `data modify ${item}.tag.a.b[0] set value 5`],
  "set from UUID, Pos, Rotation and data": [
    `data modify ${frame}.tag.UUID set from ${marker} UUID`, `data modify ${item}.tag.Pos set from ${marker} Pos`,
    `data modify ${item}.tag.Rotation set from ${marker} Rotation`, `data modify ${item}.tag.data set from ${marker} data`,
  ],
  "edit a custom list and compound": [
    `data modify ${item}.tag.list append value 3`, `data modify ${item}.tag.list prepend value 1`, `data modify ${item}.tag.list insert 1 value 2`,
    `data modify ${item}.tag.map merge value {a:1b,b:"c"}`,
  ],
  "remove custom keys": [`data remove ${item}.tag.old`, `data remove ${item}.tag.missing`],
  "store into a custom key": [`execute store result ${item}.tag.n int 2 run data get ${marker} data.n`],
  "set the name": [`data modify ${item}.tag.display.Name set value '{"text":"name","color":"red"}'`, `data modify ${frame}.tag.display.Name set value '"plain"'`],
  "set the name and lore from a sign": [
    `data modify ${item}.tag.display.Name set from block 4 -60 2 front_text.messages[0]`, `data modify ${item}.tag.display.Lore set value []`,
    `data modify ${item}.tag.display.Lore append from block 4 -60 2 front_text.messages[1]`,
    `data modify ${item}.tag.display.Lore append from block 4 -60 2 front_text.messages[2]`,
    `data modify ${item}.tag.display.Lore append value '{"text":"last"}'`,
  ],
  "edit lore lines": [
    `data modify ${item}.tag.display.Lore set value ['{"text":"a","bold":true}','{"text":"b"}']`, `data modify ${item}.tag.display.Lore prepend value '{"text":"first"}'`,
    `data modify ${item}.tag.display.Lore insert 1 value '{"text":"second"}'`, `data modify ${item}.tag.display.Lore[-1] set value '{"text":"end"}'`,
    `data remove ${item}.tag.display.Lore[0]`,
  ],
  "overwrite all lore lines": [`data modify ${item}.tag.display.Lore set value ['"a"','"b"']`, `data modify ${item}.tag.display.Lore[] set value '"c"'`],
  "remove the name and lore": [
    `data modify ${item}.tag.display.Name set value '"n"'`, `data modify ${item}.tag.display.Lore set value ['"l"']`,
    `data remove ${item}.tag.display.Name`, `data remove ${item}.tag.display.Lore`, `data remove ${item}.tag.display.Name`,
  ],
  "write in a container and in a hand": [
    `data modify ${chest}.tag.key set value 7`, `data modify ${chest}.tag.display.Name set value '{"text":"box"}'`,
    `data modify ${stand}.tag.key set value 7`, `data modify ${stand}.tag.display.Name set value '{"text":"hand"}'`,
  ],
};
/** Values that are not JSON text: 1.20.4 keeps them in the tag, and 1.20.5 drops the component. */
const INVALID = [
  `data modify ${item}.tag.display.Name set value "{broken"`, `data modify ${item}.tag.display.Name set value 5`,
  `data modify ${item}.tag.display.Lore append value "{broken"`,
];

type Json = null | string | number | boolean | Json[] | { [key: string]: Json };
/** Java 1.20.5 turns a list of ints in `custom_data` into an int array. Its elements are compared. */
const plain = (tag: NbtTag): Json => tag.type === "compound" ? Object.fromEntries([...tag.value].sort(([a], [b]) => a < b ? -1 : 1).map(([key, value]) => [key, plain(value)]))
  : tag.type === "list" ? tag.value.map(plain) : tag.type === "intArray" ? Array.from(tag.value, value => `int:${value}`) : typeof tag.value === "string" ? tag.value : `${tag.type}:${String(tag.value)}`;
const child = (tag: NbtTag | undefined, key: string) => tag?.type === "compound" ? tag.value.get(key) : undefined;
/** 1.20.5 writes `{"text":"x"}` as `"x"`. */
function text(tag: NbtTag): Json {
  if (tag.type !== "string") throw new Error("not a string");
  const value = JSON.parse(tag.value) as Json;
  return typeof value === "string" ? { text: value } : value;
}
const readable = (tag: NbtTag) => { try { return text(tag); } catch { return { invalid: plain(tag) }; } };

const pathText = (value: Extract<ArgumentValue, { kind: "nbtPath" }>, source: string): string => value.path.map((node, index) => {
  if (node.kind === "key") return `${index ? "." : ""}${JSON.stringify(node.key)}`;
  if (node.kind === "index") return `[${node.index}]`;
  if (node.kind === "all") return "[]";
  return /\[\{.*?\}\]/.exec(source)![0]; // The one filter of the cases, which the boundary keeps.
}).join("");

/** The normalized command as text: only the item paths differ. */
function rewritten(ir: CommandIR): string {
  const nodes = [...ir.context.flatMap(step => step.nodes), ...(ir.command?.nodes ?? [])];
  let line = ir.source;
  for (const node of nodes.sort((a, b) => b.start - a.start)) {
    if (node.value?.kind !== "nbtPath") continue;
    line = line.slice(0, node.start) + pathText(node.value, ir.source.slice(node.start, node.end)) + line.slice(node.end);
  }
  return line;
}

async function observe(version: string, cases: Record<string, string[]>) {
  const legacy = version === "1.20.4";
  const grammar = await setupJavaGrammar(javaGrammarSources().find(source => source.version === version)!);
  const server = await JavaServer.start({ runtime: grammar, forceload: [0, 0, 15, 15] });
  const stack = legacy ? '{id:"minecraft:stone",Count:1b,tag:{old:1b,list:[2],map:{a:0b}}}'
    : '{id:"minecraft:stone",count:1,components:{"minecraft:custom_data":{old:1b,list:[2],map:{a:0b}}}}';
  const read = async (path: string) => {
    const reply = await server.exec(`data get ${path}`);
    const value = /(?:entity|block) data: ([\s\S]*)$/.exec(reply.trim())?.[1];
    if (value === undefined) return null;
    const tag = parseSnbt(value), data = child(tag, legacy ? "tag" : "components");
    const name = legacy ? child(child(data, "display"), "Name") : child(data, "minecraft:custom_name");
    const lore = legacy ? child(child(data, "display"), "Lore") : child(data, "minecraft:lore");
    const custom = legacy ? data : child(data, "minecraft:custom_data");
    const keys = custom ? plain(custom) as { [key: string]: Json } : {};
    delete keys.display;
    return { id: plain(child(tag, "id")!), keys, name: name ? readable(name) : null, lore: lore?.type === "list" ? lore.value.map(readable) : [] };
  };
  try {
    await server.exec("scoreboard objectives add r dummy");
    const messages = `['{"text":"one","color":"gold"}','{"text":"two"}','{"text":"three","italic":false}','""']`;
    expect(await server.exec(`setblock 4 -60 2 oak_sign{front_text:{messages:${messages}}}`)).toMatch(/Changed/);
    await server.exec("setblock 7 -60 7 stone");
    const result: Record<string, { scores: number[]; item: Json; frame: Json; chest: Json; stand: Json }> = {};
    for (const [name, commands] of Object.entries(cases)) {
      for (const type of ["item", "glow_item_frame", "armor_stand", "marker"]) await server.exec(`kill @e[type=${type}]`);
      await server.exec("setblock 2 -60 2 air");
      const slot = stack.replace("{", "{Slot:0b,");
      for (const setup of [
        `summon item 3 -59 3 {Tags:["t"],NoGravity:1b,PickupDelay:32767,Item:${stack}}`, `summon glow_item_frame 7 -59 7 {Tags:["f"],Facing:1b,Item:${stack}}`,
        `summon armor_stand 9 -60 9 {Tags:["a"],HandItems:[${stack},{}]}`, `summon marker 1.5 -58 2.25 {UUID:[I;1,2,3,4],Tags:["m"],Rotation:[30f,-12.5f],data:{n:21,s:"v"}}`,
      ]) expect(await server.exec(setup), setup).toMatch(/Summoned/);
      expect(await server.exec(`setblock 2 -60 2 chest{Items:[${slot}]}`)).toMatch(/Changed/);
      const scores: number[] = [];
      for (const command of commands) {
        await server.exec("scoreboard players set result r -99");
        const line = command.startsWith("execute ") ? command.replace("execute ", "execute store result score result r ") : `execute store result score result r run ${command}`;
        await server.exec(line);
        scores.push(Number(/ has (-?\d+) \[/.exec(await server.exec("scoreboard players get result r"))?.[1]));
      }
      result[name] = { scores, item: await read(item), frame: await read(frame), chest: await read(chest), stand: await read(stand) };
    }
    return result;
  } finally { await server.stop(); }
}

it("writes to an item tag as Java 1.20.4 does, through the component paths of 1.20.5 (#1418)", async () => {
  const [old, next] = await Promise.all(["1.20.4", "1.20.5"].map(async version => {
    const grammar = await setupJavaGrammar(javaGrammarSources().find(source => source.version === version)!);
    return new CommandParser(loadGrammarTree(grammar), grammar);
  }));
  const normalize = (command: string) => {
    const parsed = old!.parse(command);
    if (!parsed.ok) throw new Error(`${command}: ${parsed.error.message}`);
    return normalize1_20_5ItemsAndText(toCommandIR(command, parsed.nodes));
  };
  const converted = Object.fromEntries(Object.entries(CASES).map(([name, commands]) => [name, commands.map(command => {
    const result = normalize(command);
    if (!result.ok) throw new Error(`${command}: ${result.reason}`);
    const line = rewritten(result.ir);
    expect(line).not.toContain("tag.");
    expect(next!.parse(line).ok, line).toBe(true);
    return line;
  })]));
  for (const command of INVALID) expect(normalize(command), command).toMatchObject({ ok: false, reason: expect.stringContaining("JSON テキスト") });

  const java = await observe("1.20.4", CASES);
  for (const [name, { scores, item }] of Object.entries(java)) {
    expect(item, name).toMatchObject({ id: "minecraft:stone" });
    expect(scores[0], name).toBeGreaterThan(0);
  }
  expect(await observe("1.20.5", converted)).toEqual(java);

  // Why those values are not converted: the later version does not keep them.
  const invalid = { name: [INVALID[0]!], number: [INVALID[1]!], lore: [INVALID[2]!] };
  const kept = await observe("1.20.4", invalid);
  const dropped = await observe("1.20.5", Object.fromEntries(Object.entries(invalid).map(([name, commands]) => [name, commands.map(command =>
    command.replace("tag.display.Name", 'components."minecraft:custom_name"').replace("tag.display.Lore", 'components."minecraft:lore"'))])));
  const texts = (result: typeof kept) => Object.entries(result).map(([name, { scores, item }]) => {
    const { id, name: title, lore } = item as { [key: string]: Json };
    return [name, scores, id, title, lore];
  });
  const stone = "minecraft:stone";
  expect(texts(kept)).toEqual([
    ["name", [1], stone, { invalid: "{broken" }, []], ["number", [1], stone, { invalid: "int:5" }, []], ["lore", [1], stone, null, [{ invalid: "{broken" }]],
  ]);
  expect(texts(dropped)).toEqual([["name", [1], stone, null, []], ["number", [1], stone, null, []], ["lore", [1], stone, null, []]]);
}, 300_000);
