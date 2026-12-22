// #1180: every equipment read the host fails for want of equippable or a slot probe is warned about when converting.
import { describe, expect, it, vi } from "vitest";

vi.mock("@minecraft/server", () => ({
  ItemStack: class { typeId: string; amount = 1; maxAmount = 64; constructor(type: string) { this.typeId = type; } },
}));
import type { NbtPathNode } from "../../core/src/command/arguments.ts";
import { CommandParser, toCommandIR } from "../../core/src/command/parser.ts";
import { normalizeCommandIR } from "../../core/src/command/normalize-command.ts";
import { equipmentReadProblem } from "../../core/src/features/entity_nbt/virtual.ts";
import { entityItems } from "./item-nbt.ts";
import type { Entity } from "@minecraft/server";

const items = entityItems(new Map([["minecraft:paper", "minecraft:paper"]]));
// Bedrock type, then the Java type the converter names.
const types = [
  ["minecraft:player", "minecraft:player"], ["minecraft:zombie", "minecraft:zombie"], ["minecraft:villager_v2", "minecraft:villager"],
  ["minecraft:copper_golem", "minecraft:copper_golem"], ["minecraft:cow", "minecraft:cow"],
] as const;
/** A player wears nothing; mobs answer every probe as empty. */
function entity(typeId: string): Entity {
  const equippable = {getEquipment: () => undefined};
  return {
    typeId,
    getComponent: (name: string) => name === "minecraft:equippable" && typeId === "minecraft:player" ? equippable : undefined,
    runCommand: () => ({successCount: 0}),
  } as unknown as Entity;
}

const parser = new CommandParser({type: "root", children: {data: {type: "literal", children: {get: {type: "literal", children: {entity: {type: "literal", children: {
  target: {type: "argument", parser: "minecraft:entity", properties: {type: "entities", amount: "single"}, children: {
    path: {type: "argument", parser: "minecraft:nbt_path", executable: true},
  }},
}}}}}}}}, {textFormat: "snbt", version: "1.21.4"});
/** The path as the converter sees it, legacy keys normalized for 1.21.4. */
function path(text: string, version = "26.3"): NbtPathNode[] {
  const source = `data get entity @s ${text}`;
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(parsed.error.message);
  const normalized = normalizeCommandIR(toCommandIR(source, parsed.nodes), version);
  if (!normalized.ok) throw Error(normalized.reason);
  const value = normalized.ir.command!.nodes[3]!.value;
  if (value?.kind !== "nbtPath") throw Error("no path");
  return value.path;
}

const paths = [
  ['equipment.mainhand.components."minecraft:custom_data"{id:"memo"}', "26.3"],
  ['equipment.mainhand.components."minecraft:custom_data"', "26.3"],
  ['equipment.mainhand{id:"minecraft:paper"}.count', "26.3"],
  ['equipment.mainhand{id:"minecraft:paper",count:2}.id', "26.3"],
  ['equipment.mainhand{id:"minecraft:paper",count:0}.id', "26.3"],
  ['equipment.mainhand{id:"minecraft:paper"}', "26.3"],
  ["equipment.mainhand.id", "26.3"],
  ["equipment.mainhand", "26.3"],
  ["equipment", "26.3"],
  ['HandItems[{id:"minecraft:paper"}].count', "1.21.4"],
  ['HandItems[{id:"minecraft:paper"}].components', "1.21.4"],
  ["HandItems[0]", "1.21.4"],
] as const;

function hostError(typeId: string, nodes: NbtPathNode[]): string | undefined {
  try { items.read(entity(typeId), nodes); } catch (error) { return String(error); }
}
const shapeError = /equipment requires equippable or a slot filter|legacy equipment has no verified Bedrock slots/;

describe("equipment reads by target type (#1180)", () => {
  for (const [text, version] of paths) it(text, () => {
    const nodes = path(text, version);
    const failing: string[] = [];
    for (const [bedrock, java] of types) {
      const error = hostError(bedrock, nodes);
      const problem = equipmentReadProblem(nodes, java);
      if (error && shapeError.test(error)) {
        failing.push(java);
        expect(problem, `${java} fails in the host: ${error}`).toHaveProperty("rejection");
      } else expect(problem, `${java} reads in the host`).toBeUndefined();
    }
    // An unknown target is warned about whenever one of the types fails.
    const unknown = equipmentReadProblem(nodes, undefined);
    if (failing.length) expect(unknown).toHaveProperty("warning");
    else expect(unknown).toBeUndefined();
  });

  it("reads the components only on players, and slot probes also on mobs including copper golems", () => {
    const components = path(paths[0][0]), probe = path(paths[2][0]), legacy = path(paths[9][0], "1.21.4");
    expect(hostError("minecraft:copper_golem", components)).toMatch(shapeError);
    expect(hostError("minecraft:copper_golem", probe)).toBeUndefined();
    expect(hostError("minecraft:cow", probe)).toMatch(shapeError);
    expect(hostError("minecraft:player", legacy)).toMatch(shapeError);
    expect(hostError("minecraft:zombie", legacy)).toBeUndefined();
    expect(equipmentReadProblem(components, "minecraft:player")).toBeUndefined();
    expect(equipmentReadProblem(components, "minecraft:copper_golem")).toEqual({rejection: expect.stringContaining("hasitem")});
    expect(equipmentReadProblem(components, undefined)).toEqual({warning: "equipment: the runtime reads this path only when the target is a player; the line fails for other entities"});
    expect(equipmentReadProblem(probe, "minecraft:copper_golem")).toBeUndefined();
    expect(equipmentReadProblem(probe, undefined)).toEqual({warning: expect.stringContaining("a player or one of armor_stand, zombie, skeleton, piglin, villager, copper_golem")});
  });
});
