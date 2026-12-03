import { existsSync, readFileSync } from "node:fs";
import { it, expect } from "vitest";
import { CommandParser, MappingLookup, type CommandTreeNode, type RewriteContext } from "@je2be/core";
import { paths } from "../packages/bridge/src/paths.ts";
import { runtimeCommandCoverage } from "./runtime-coverage.ts";

it.skipIf(!existsSync(paths.commandsReport))("accepts execute selector score holders through corpus coverage", () => {
  const context: RewriteContext = {
    parser: new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt", version: "26.3"}),
    mappings: new MappingLookup({schemaVersion: 1, source: {repository: "fixture", revision: "fixture", javaVersion: "test", bedrockVersion: "test", sha256: {}}, blocks: [], items: []}),
    blockDefaults: () => undefined,
  };
  for (const source of [
    "execute as @e if score @s obj matches 1 run scoreboard players set #ok obj 1",
    "execute as @a store result score @s obj run scoreboard players get #value obj",
    "execute store success score @a obj run scoreboard players get #value obj",
    ...["=", "<", "<=", ">", ">="].flatMap(op => ["if", "unless"].map(polarity =>
      `execute ${polarity} score @e[limit=1,tag=a] obj ${op} @p obj run scoreboard players set #ok obj 1`)),
  ]) expect(runtimeCommandCoverage(source, context), source).toEqual({handled: true, route: "core"});
});
