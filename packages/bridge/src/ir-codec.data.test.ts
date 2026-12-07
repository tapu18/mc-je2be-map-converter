// Node test using the server-generated grammar; no server process is needed.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CommandParser, deserializeCommandIR, serializeCommandIR, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { readFunctionLines } from "@je2be/converter";
import { paths } from "./paths.ts";
import { loadScenarios } from "./scenario/load.ts";
import type { Action } from "./scenario/types.ts";

/** Commands a scenario places to check that Java fails only their command block (#760). */
const invalid = new Map([
  ["convert/chain-skipped-blocks", ["playsound random.orb @p ~~~ 5 1", "scoreboard players  set #b0 cb 1"]],
]);

it("round trips all Java scenario commands with the generated grammar", () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
  const commands: string[] = [];
  let skip: string[] = [];
  const actions = (items: Action[] = []) => items.forEach(a => {
    if ("run" in a) commands.push(a.run);
    if ("commandBlocks" in a) commands.push(...a.commandBlocks.map(b => b.command).filter(command => !skip.includes(command)));
  });
  for (const s of loadScenarios()) {
    skip = invalid.get(s.id) ?? [];
    for (const command of skip) expect(parser.parse(command).ok, `${s.id}: ${command}`).toBe(false);
    commands.push(...s.setup);
    actions(s.actions); actions(s.play);
    for (const lines of Object.values(s.datapack?.functions ?? {})) {
      const logical = readFunctionLines(lines.join("\n"));
      if (!logical.ok) throw new Error(`${s.id}: ${logical.reason}`);
      commands.push(...logical.lines.map(line => line.text).filter(line => line && !line.startsWith("#") && !line.startsWith("$")));
    }
  }
  let bytes = 0;
  for (const source of commands) {
    const parsed = parser.parse(source);
    if (!parsed.ok) throw new Error(`${source}: ${parsed.error.message} at ${parsed.error.position}`);
    const document = {grammarVersion: "26.3", textFormat: "snbt" as const, ir: toCommandIR(source, parsed.nodes)};
    const json = serializeCommandIR(document);
    bytes += Buffer.byteLength(json);
    expect(deserializeCommandIR(json), source).toEqual({ok: true, document});
  }
  expect(commands.length).toBeGreaterThan(0);
  console.log(`scenario IR: ${commands.length} commands, ${bytes} UTF-8 bytes`);
});
