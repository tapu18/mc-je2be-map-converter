import { readFileSync } from "node:fs";
import { CommandParser, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { paths } from "../paths.ts";

const itemIds = ["minecraft:apple", "minecraft:feather"];
export const itemSpawns = [
  {id: itemIds[0]!, count: 3, x: 2.5, y: 91, onGround: true},
  {id: itemIds[0]!, count: 1, x: 8.5, y: 91, onGround: true},
  {id: itemIds[1]!, count: 3, x: 14.5, y: 91, onGround: true},
  {id: itemIds[1]!, count: 1, x: 5.5, y: 210, onGround: false},
];
export const floor = "fill 0 89 0 15 89 7 stone";
export const probeTag = "nbt_selector";
export const probes = {
  all: "",
  item: ',nbt={Item:{id:"minecraft:apple"}}',
  count: ',nbt={Item:{count:3}}',
  both: ',nbt={Item:{id:"minecraft:apple",count:3}}',
  negated: ',nbt=!{Item:{id:"minecraft:apple",count:3}}',
  wrongCountType: ',nbt={Item:{id:"minecraft:apple",count:3b}}',
  stackExists: ',nbt={Item:{}}',
  onGround: ',nbt={OnGround:1b}',
  airborne: ',nbt=!{OnGround:1b}',
  combined: ',nbt={Item:{id:"minecraft:apple"},OnGround:1b},nbt=!{Item:{count:3}}',
};
export const selectorCommand = (args: string) => `execute if entity @e[type=item,tag=${probeTag}${args}]`;
/** Run in order after the selector probes. Each records the number of killed items, and 0 for a failure (#690). */
export const killProbes = {
  match: ',nbt={Item:{id:"minecraft:apple",count:3}}',
  none: ',nbt={Item:{id:"minecraft:apple",count:64}}',
  negated: ',nbt=!{Item:{id:"minecraft:apple"}}',
};
export const killCommand = (args: string) => `kill @e[type=item,tag=${probeTag}${args}]`;
export const unsupportedProbe = selectorCommand(",nbt=!{Item:{components:{}}}");
export const selectorGolden = new URL("./entity-nbt-selector.java.json", import.meta.url);

export function selectorParser() {
  const tree: CommandTreeNode = JSON.parse(readFileSync(paths.commandsReport, "utf8"));
  const parser = new CommandParser(tree, {textFormat: "snbt"});
  return (command: string) => {
    const parsed = parser.parse(command);
    if (!parsed.ok) throw Error(parsed.error.message);
    return toCommandIR(command, parsed.nodes);
  };
}
