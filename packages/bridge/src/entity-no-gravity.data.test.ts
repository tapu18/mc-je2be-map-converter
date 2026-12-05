import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CommandParser, executeCommand, nbt, RuntimeState, toCommandIR, type CommandTreeNode, type ExecutionHost, type RuntimeEntity } from "@je2be/core";
import { paths } from "./paths.ts";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const parseCommand = (source: string) => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(parsed.error.message);
  return toCommandIR(source, parsed.nodes);
};

// #513: armor stand NoGravity is absent while gravity applies, like the Java save data.
it("writes armor stand NoGravity and matches it in nbt= selectors", () => {
  const stands = new Map<string, boolean>();
  const entities: RuntimeEntity[] = ["a", "b"].map(id => ({id, type: "minecraft:armor_stand", tags: [id], position: [0, 0, 0], dimension: "minecraft:overworld", eyeHeight: 1, rotation: [0, 0]}));
  const writes: Parameters<NonNullable<ExecutionHost["writeEntityFields"]>>[1][] = [];
  const host: ExecutionHost = {
    entities: () => entities, readBlock: () => undefined,
    readEntityField: (id, key) => key === "NoGravity" ? (stands.get(id) ? {value: nbt.byte(1)} : {}) : undefined,
    writeEntityFields: (id, fields) => {
      writes.push(fields);
      if (fields.noGravity !== undefined) stands.set(id, fields.noGravity);
      return {success: true, result: 1};
    },
  };
  const state = new RuntimeState(host);
  const run = (line: string) => executeCommand(state, parseCommand(line));
  expect(run("execute if entity @e[nbt={NoGravity:1b}]")).toMatchObject({success: false});
  expect(run("data merge entity @e[tag=a,limit=1] {NoGravity:1b}")).toMatchObject({success: true});
  expect(writes).toEqual([{noGravity: true}]);
  expect(run("execute if entity @e[nbt={NoGravity:1b}]")).toMatchObject({success: true, result: 1});
  expect(run("execute if entity @e[nbt=!{NoGravity:1b}]")).toMatchObject({success: true, result: 1});
  expect(run("data remove entity @e[tag=a,limit=1] NoGravity")).toMatchObject({success: true});
  expect(writes.at(-1)).toEqual({noGravity: false});
  expect(run("execute if entity @e[nbt={NoGravity:1b}]")).toMatchObject({success: false});
  expect(run("data modify entity @e[tag=b,limit=1] NoGravity set value \"yes\"")).toMatchObject({success: false, error: expect.stringContaining("NoGravity: expected an integer boolean")});
});
