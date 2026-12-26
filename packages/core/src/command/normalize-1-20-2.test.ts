import { expect, it } from "vitest";
import { nbtToPlain } from "../java/world.ts";
import type { NbtCompound } from "../nbt/nbt.ts";
import type { ArgumentValue } from "./arguments.ts";
import { normalize1_20_2Effects, upgrade1_20_2ItemTag } from "./normalize-1-20-2.ts";
import { normalizeCommandIR } from "./normalize-command.ts";
import { CommandParser, toCommandIR, type CommandIR, type CommandTreeNode } from "./parser.ts";
import { parseSnbt } from "./snbt.ts";

const literal = (children: Record<string, CommandTreeNode>): CommandTreeNode => ({ type: "literal", children });
const arg = (parser: string, children?: Record<string, CommandTreeNode>): CommandTreeNode => ({ type: "argument", parser, executable: true, ...(children && { children }) });
const value = literal({ value: literal({ value: arg("minecraft:nbt_tag") }) });
const targets = (rest: Record<string, CommandTreeNode>) => ({
  entity: literal({ target: arg("minecraft:entity", rest) }), block: literal({ targetPos: arg("minecraft:block_pos", rest) }), storage: literal({ target: arg("minecraft:resource_location", rest) }),
});
const again = { redirect: ["execute"] };
const tree: CommandTreeNode = { type: "root", children: {
  setblock: literal({ pos: arg("minecraft:block_pos", { block: arg("minecraft:block_state") }) }),
  give: literal({ targets: arg("minecraft:entity", { item: arg("minecraft:item_stack") }) }),
  clear: literal({ targets: arg("minecraft:entity", { item: arg("minecraft:item_predicate") }) }),
  summon: literal({ entity: arg("minecraft:resource_location", { pos: arg("minecraft:vec3", { nbt: arg("minecraft:nbt_compound_tag") }) }) }),
  data: literal({ merge: literal(targets({ nbt: arg("minecraft:nbt_compound_tag") })), get: literal(targets({ path: arg("minecraft:nbt_path") })),
    modify: literal(targets({ targetPath: arg("minecraft:nbt_path", { set: value, append: value }) })) }),
  execute: literal({
    if: literal({ entity: literal({ entities: { ...arg("minecraft:entity"), ...again } }), data: literal(targets({ path: { ...arg("minecraft:nbt_path"), ...again } })) }),
    run: { type: "literal" },
  }),
} };
const parse = (source: string, version = "1.20.1"): CommandIR => {
  const result = new CommandParser(tree, { version, textFormat: "json" }).parse(source);
  if (!result.ok) throw new Error(`${source}: ${JSON.stringify(result.error)}`);
  return toCommandIR(source, result.nodes);
};
const values = (ir: CommandIR): (ArgumentValue | undefined)[] => [...ir.context.flatMap(step => step.nodes), ...ir.command?.nodes ?? []].map(node => node.value);
const upgraded = (source: string) => {
  const result = normalize1_20_2Effects(parse(source));
  if (!result.ok) throw new Error(result.reason);
  return values(result.ir);
};

it.each([
  ["summon zombie 0 0 0 {ActiveEffects:[{Id:1b,Amplifier:-1b,Duration:20,ShowParticles:0b},{Id:99},{id:2}],Tags:[a]}", 'summon zombie 0 0 0 {active_effects:[{id:"minecraft:speed",amplifier:0b,duration:20,show_particles:0b}],Tags:[a]}'],
  ["summon pig 0 0 0 {Passengers:[{id:zombie,ActiveEffects:[{Id:33}]}],active_effects:[{id:speed}]}", 'summon pig 0 0 0 {Passengers:[{id:zombie,active_effects:[{id:"minecraft:darkness"}]}]}'],
  ["summon arrow 0 0 0 {CustomPotionEffects:[{Id:19,Duration:1}]}", 'summon arrow 0 0 0 {custom_potion_effects:[{id:"minecraft:poison",duration:1}]}'],
  ["setblock 0 0 0 beacon{Primary:1,Secondary:2}", 'setblock 0 0 0 beacon{primary_effect:"minecraft:speed"}'],
  ["setblock 0 0 0 spawner{SpawnData:{entity:{id:zombie,ActiveEffects:[{Id:1}]}}}", 'setblock 0 0 0 spawner{SpawnData:{entity:{id:zombie,active_effects:[{id:"minecraft:speed"}]}}}'],
  ["setblock 0 0 0 chest{Items:[{id:potion,tag:{CustomPotionEffects:[{Id:1}]}}]}", 'setblock 0 0 0 chest{Items:[{id:potion,tag:{custom_potion_effects:[{id:"minecraft:speed"}]}}]}'],
  ["give @a suspicious_stew{Effects:[{EffectId:1,EffectDuration:9}]}", 'give @a suspicious_stew{effects:[{id:"minecraft:speed",duration:9}]}'],
  ["data merge entity @s {ActiveEffects:[{Id:5}]}", 'data merge entity @s {active_effects:[{id:"minecraft:strength"}]}'],
  ["data modify entity @s ActiveEffects set value [{Id:5}]", 'data modify entity @s active_effects set value [{id:"minecraft:strength"}]'],
  ["execute if entity @e[nbt={ActiveEffects:[{Id:1},{Id:1}]}]", 'execute if entity @e[nbt={active_effects:[{id:"minecraft:speed"}]}]'],
  ["execute if data entity @s ActiveEffects[{Id:1}].Amplifier", 'execute if data entity @s active_effects[{id:"minecraft:speed"}].amplifier'],
  ["execute if data entity @s {ActiveEffects:[{Id:1}]}", 'execute if data entity @s {active_effects:[{id:"minecraft:speed"}]}'],
  ["data get entity @s ActiveEffects[0].Duration", "data get entity @s active_effects[0].duration"],
])("%s", (source, expected) => expect(upgraded(source)).toEqual(values(parse(expected))));

it.each([
  "data modify storage a:b ActiveEffects set value [{Id:1}]", "data merge storage a:b {ActiveEffects:[{Id:1}]}", "execute if data storage a:b ActiveEffects[{Id:1}]",
  "give @a stick{CustomPotionEffects:[{Id:1}],Effects:[1]}", "summon marker 0 0 0 {data:{ActiveEffects:[{Id:1}],Effects:1}}",
])("keeps the map's own data: %s", source => expect(upgraded(source)).toEqual(values(parse(source))));

it.each(["data get entity @s ActiveEffects", "data get entity @s ActiveEffects[0].Id", "data modify entity @s ActiveEffects append value {Id:1}", "execute if data block 0 0 0 Primary"])("reports %s", source =>
  expect(normalize1_20_2Effects(parse(source))).toMatchObject({ ok: false, reason: expect.stringContaining("1.20.1 以前の") }));

it("runs for the versions before 1.20.2 only", () => {
  const source = "execute if entity @e[nbt={ActiveEffects:[{Id:1}]}]";
  const nbtOf = (version: string) => { const result = normalizeCommandIR(parse(source, version), version); return JSON.stringify(result.ok && values(result.ir), (_, one: unknown) => one instanceof Map ? [...one] : one); };
  expect(nbtOf("1.20.1")).toContain("active_effects");
  expect(nbtOf("1.20.2")).toContain("ActiveEffects");
});

it("makes a cloud's effects potion contents", () => {
  const result = normalizeCommandIR(parse('summon area_effect_cloud 0 0 0 {Effects:[{Id:25,Duration:7}],Potion:"minecraft:empty",Color:3}'), "1.20.1");
  if (!result.ok) throw new Error(result.reason);
  expect(values(result.ir)).toEqual(values(parse('summon area_effect_cloud 0 0 0 {potion_contents:{custom_color:3,custom_effects:[{id:"minecraft:levitation",duration:7}]}}')));
});

it("upgrades an item without a known ID", () => {
  const tag = (text: string) => nbtToPlain(upgrade1_20_2ItemTag(parseSnbt(text) as NbtCompound, undefined, false));
  expect(tag("{CustomPotionEffects:[{Id:1}],a:1b}")).toEqual({ custom_potion_effects: [{ id: "minecraft:speed" }], a: 1 });
  expect(tag("{Effects:[{EffectId:1}]}")).toEqual({ effects: [{ id: "minecraft:speed" }] });
  expect(tag("{Effects:[{mine:1}]}")).toEqual({ Effects: [{ mine: 1 }] });
});
