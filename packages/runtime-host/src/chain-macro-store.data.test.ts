import { readFileSync } from "node:fs";
import { CommandParser, compileMacroTemplate, MappingLookup, RuntimeState, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { expect, it } from "vitest";
import { paths } from "../../bridge/src/paths.ts";
import { macroCallResult, macroDelegatedResult } from "../../converter/src/chain-assessment.ts";
import { compileRuntimeChain, delegatedResult } from "../../converter/src/command-chains.ts";
import { classifyReason } from "../../converter/src/convert-report/reason-rules.ts";
import { fixedJavaVersion } from "../../converter/src/java-grammars.ts";

it("runs macro lines whose own stores use their outcome (#1638)", () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
  const macro = (text: string) => {
    const template = compileMacroTemplate(parser, text, fixedJavaVersion);
    if (!template.ok) throw Error(`${text}: ${template.reason}`);
    return template.ir;
  };
  const parse = (source: string) => {
    const parsed = parser.parse(source);
    if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
    return toCommandIR(source, parsed.nodes);
  };
  const title = "title @a actionbar \"x\"";
  const judge = (line: string, ...later: string[]) => {
    const functions = new RuntimeState();
    functions.functions.set("t:outer", [parse("function t:lines {n:1}")]);
    functions.functions.set("t:lines", [macro(line)]);
    functions.functions.set("t:shown", [parse(`return run ${title}`)]);
    return compileRuntimeChain(["function t:outer", ...later].map((command, z) => ({
      dimension: "minecraft:overworld", pos: [0, 0, z], kind: z ? "chain" : "impulse", facing: "south",
      conditional: z > 0, auto: true, trackOutput: false, command,
    })) as Parameters<typeof compileRuntimeChain>[0], {parser, mappings: new MappingLookup({
      schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks: [], items: [],
    }), blockDefaults: () => undefined}, fixedJavaVersion, "snbt", functions, new Map([[title, title], [`return run ${title}`, title]]));
  };
  const runs = {deferred: "macro", skipped: [], unresolved: []};
  for (const line of [
    "$execute store success score #s r run data modify storage t:s used[$(n)] set value 1",
    "$execute store result storage t:s a int 1 run scoreboard players add #s r $(n)",
    "$execute store success score #s r run title @a actionbar \"$(n)\"",
    "$execute store result score #s r run title @s actionbar \"$(n)\"",
    "$execute store result score #s r run say $(n)",
    "$execute store result score #s r run tag @e[limit=1] add n$(n)",
  ]) expect(judge(line), line).toMatchObject(runs);
  // Bedrock does not tell the number, so these lines fail alone and the report names them.
  for (const line of [
    "$execute store result score #s r run title @a actionbar \"$(n)\"",
    "$execute store result score #s r run tag @e add n$(n)",
    "$execute store result score #s r run weather rain $(n)",
  ]) expect(judge(line), line).toMatchObject({...runs, unresolved: [{reason: `${macroDelegatedResult}: t:lines: ${line}`}]});
  const open = "$execute store result score #s r run function t:$(n)";
  expect(judge(open)).toMatchObject({...runs, unresolved: [{reason: `${macroCallResult}: t:lines: ${open}`}]});
  // A named function is followed like that of a static line.
  expect(judge("$execute store result score #s$(n) r run function t:shown")).toMatchObject({reason: delegatedResult});
  // The success is known, since the chain runs in the writable phase.
  expect(judge("$execute store success score #s$(n) r run function t:shown")).toMatchObject({deferred: "success", skipped: [], unresolved: []});
  // A caller uses what the macro line returns.
  expect(judge("$return $(n)", "scoreboard players set #ok r 1")).toMatchObject({...runs, unresolved: []});
  expect(judge("$return run title @a actionbar \"$(n)\"", "scoreboard players set #ok r 1")).toMatchObject({...runs, unresolved: []});
  for (const line of ["$return run function t:$(n)", "$return run team add n$(n)"]) {
    expect(judge(line, "scoreboard players set #ok r 1"), line).toMatchObject({reason: expect.stringMatching(/^呼び出し先のマクロ命令の結果/)});
  }
});

it("gives the lines that may fail their own report codes", () => {
  expect(classifyReason("chain", `${macroDelegatedResult}: $title`)).toMatchObject({code: "CHAIN_MACRO_RESULT"});
  expect(classifyReason("chain", `${macroCallResult}: $function`)).toMatchObject({code: "CHAIN_MACRO_CALL_RESULT"});
});
