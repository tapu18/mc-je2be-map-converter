import { readFileSync } from "node:fs";
import { executeCommand, nbt, RuntimeState, type RuntimeEntity } from "@je2be/core";
import { expect, it } from "vitest";
import { itemSpawns, killCommand, killProbes, probes, probeTag, selectorCommand, selectorGolden, selectorParser, unsupportedProbe } from "./scenario/entity-nbt-selector.ts";

it("matches Java's selector counts using the virtual NBT host", () => {
  const entities: RuntimeEntity[] = itemSpawns.map(({x, y}, index) => ({
    id: String(index), type: "minecraft:item", tags: [probeTag],
    dimension: "minecraft:overworld", position: [x, y, 3.5], rotation: [0, 0], eyeHeight: 0,
  }));
  const state = new RuntimeState({
    entities: () => entities,
    readBlock: () => undefined,
    readEntityField: (id, key) => {
      expect(key).toBe("OnGround");
      return {value: nbt.byte(itemSpawns[Number(id)]!.onGround ? 1 : 0)};
    },
    readEntityItemNbt: (id, path) => {
      const stack = itemSpawns[Number(id)]!;
      expect(path[0]).toEqual({kind: "key", key: "Item"});
      const field = path[1];
      expect(field).toMatchObject({kind: "key", key: expect.stringMatching(/^(id|count)$/)});
      return {ok: true, values: [field?.kind === "key" && field.key === "id" ? nbt.string(stack.id) : nbt.int(stack.count)]};
    },
    runNative: () => { throw Error("unexpected native delegation"); },
    killEntity: id => {
      entities.splice(entities.findIndex(entity => entity.id === id), 1);
      return {success: true, result: 1};
    },
  });
  const parse = selectorParser();
  const run = (line: string) => executeCommand(state, parse(line));
  const {counts, kills} = JSON.parse(readFileSync(selectorGolden, "utf8")) as
    {counts: Record<keyof typeof probes, number>; kills: Record<keyof typeof killProbes | "remaining", number>};
  for (const [name, args] of Object.entries(probes)) {
    const count = counts[name as keyof typeof probes];
    expect(run(selectorCommand(args)), name).toEqual(count ? {success: true, result: count} : {success: false, error: "condition failed"});
  }
  expect(run('execute as @e[type=item,nbt={Item:{id:"minecraft:feather"}},sort=nearest,limit=1] if entity @s[nbt={Item:{count:3}}]'))
    .toEqual({success: true, result: 1});
  expect(run(unsupportedProbe)).toMatchObject({success: false, error: expect.stringContaining("nbt= cannot read Item.components")});
  expect(run("execute unless entity @e[tag=missing,nbt={Inventory:[]}]")).toMatchObject({
    success: false, error: expect.stringContaining("nbt= cannot read Inventory"),
  });
  for (const [name, args] of Object.entries(killProbes)) {
    const count = kills[name as keyof typeof killProbes];
    expect(run(killCommand(args)), name).toEqual(count ? {success: true, result: count} : {success: false, error: "no entity was found"});
  }
  expect(run(selectorCommand(""))).toEqual({success: true, result: kills.remaining});
  const unavailable = new RuntimeState({entities: () => entities, readBlock: () => undefined});
  expect(executeCommand(unavailable, parse(selectorCommand(probes.negated)))).toEqual({
    success: false, error: "unsupported entity NBT: host cannot read item fields",
  });
});
