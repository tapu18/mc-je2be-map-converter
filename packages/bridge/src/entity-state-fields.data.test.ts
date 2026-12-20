import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CommandParser, entityNbtNeedsWritablePhase, executeCommand, nbt, RuntimeState, toCommandIR, type CommandTreeNode, type ExecutionHost } from "@je2be/core";
import type { EntityField, EntityFieldUpdate } from "@je2be/core/host";
import { paths } from "./paths.ts";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, { textFormat: "snbt" });
const parse = (source: string) => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(parsed.error.message);
  return toCommandIR(source, parsed.nodes);
};

/** What the core hands to the host for Health, Invulnerable, Owner, Thrower, PickupDelay (#892), Age (#970), NoAI and weather_state (#1179). */
it("validates and converts entity state fields as Java loads them", () => {
  const fields: Partial<Record<EntityField, ReturnType<NonNullable<ExecutionHost["readEntityField"]>>>> = {
    Health: { value: nbt.float(10) }, Invulnerable: { value: nbt.byte(0) }, Owner: {}, Thrower: {}, PickupDelay: { error: "unknown delay", writable: true }, Age: { value: nbt.short(0) }, NoAI: {}, weather_state: { value: nbt.string("unaffected") },
  };
  const writes: EntityFieldUpdate[] = [];
  const state = new RuntimeState({
    entities: () => [{ id: "a", type: "minecraft:cow", tags: [], position: [0, 0, 0], dimension: "minecraft:overworld", eyeHeight: 1, rotation: [0, 0] }],
    readBlock: () => undefined, writeEntityTransform: () => ({ success: true, result: 1 }),
    readEntityField: (_id, key) => fields[key],
    writeEntityFields: (_id, update) => { writes.push(update); return { success: true, result: 1 }; },
  });
  const run = (line: string) => executeCommand(state, parse(line));
  const set = (path: string, value: string) => run(`data modify entity @e[limit=1] ${path} set value ${value}`);
  const cases: [string, string, EntityFieldUpdate][] = [
    ["Health", "7.3d", { health: Math.fround(7.3) }], ["Health", "5", { health: 5 }], ["Health", "-3f", { health: -3 }],
    ["Invulnerable", "true", { invulnerable: true }], ["Invulnerable", "0.5d", { invulnerable: false }], ["Invulnerable", "256", { invulnerable: false }],
    ["Owner", "[I;1,2,3,4]", { owner: [1, 2, 3, 4] }], ["Owner", "[1,2,3,4]", { owner: [1, 2, 3, 4] }],
    ["Owner", "[I;1,2,3]", { owner: null }], ["Thrower", "\"x\"", { thrower: null }],
    ["PickupDelay", "32767s", { pickupDelay: 32767 }], ["PickupDelay", "40000", { pickupDelay: -25536 }], ["PickupDelay", "1.9d", { pickupDelay: 1 }],
    ["Age", "5998", { age: 5998 }], ["Age", "-32768s", { age: -32768 }], ["Age", "-5.5f", { age: -6 }], ["Age", "\"x\"", { age: 0 }],
    ["NoAI", "true", { noAi: true }], ["NoAI", "256", { noAi: false }], ["weather_state", "\"oxidized\"", { weatherState: "oxidized" }], ["weather_state", "\"rusty\"", { weatherState: "unaffected" }], ["weather_state", "2", { weatherState: "unaffected" }],
  ];
  for (const [path, value, update] of cases) {
    expect(set(path, value), `${path} ${value}`).toEqual({ success: true, result: 1 });
    expect(writes.at(-1), `${path} ${value}`).toEqual(update);
  }
  expect(run("data remove entity @e[limit=1] Health")).toMatchObject({ success: true });
  expect(writes.at(-1)).toEqual({ health: null });
  const count = writes.length;
  expect(set("Health", "10f")).toEqual({ success: false, error: "nothing changed" });
  expect(set("Health", "\"x\"")).toEqual({ success: false, error: "Health: expected a finite number" });
  expect(set("Owner[0]", "1").success).toBe(false);
  expect(run("data remove entity @e[limit=1] Owner")).toEqual({ success: false, error: "nothing changed" });
  // A delay that was never written can be replaced, but not read.
  expect(run("data get entity @e[limit=1] PickupDelay")).toEqual({ success: false, error: "unknown delay" });
  expect(writes).toHaveLength(count);
  expect(run("execute store result entity @e[limit=1] Health float 0.5 run data get entity @e[limit=1] Health")).toMatchObject({ success: true, result: 10 });
  expect(writes.at(-1)).toEqual({ health: 5 });
  fields.Owner = { value: { type: "intArray", value: Int32Array.of(1, 2, 3, 4) } };
  expect(run("data get entity @e[limit=1] Owner[3]")).toEqual({ success: true, result: 4 });
});

it("defers chains that read a UUID, which may assign one", () => {
  expect(entityNbtNeedsWritablePhase(parse("data modify storage a:b c set from entity @e[limit=1] UUID"))).toBe(true);
  expect(entityNbtNeedsWritablePhase(parse("execute if data entity @e[limit=1] Owner run say hi"))).toBe(true);
  expect(entityNbtNeedsWritablePhase(parse("data get entity @e[limit=1] Health"))).toBe(false);
});
