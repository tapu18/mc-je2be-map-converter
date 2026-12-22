import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  CommandParser, compileMacroTemplate, deserializeCommandIR, executeCommand, isNoResult, nbtToPlain, normalizeCommandIR, parseSnbt,
  RuntimeState, serializeCommandIR, toCommandIR, type CommandTreeNode, type ExecutionHost, type RuntimeEntity,
} from "@je2be/core";
import { paths } from "../../bridge/src/paths.ts";
import { loadScenarios, readGolden } from "../../bridge/src/scenario/load.ts";
import { expandMacro } from "../../core/src/command/macro-arguments.ts";

const scenarios = loadScenarios();
const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});

// The BDS host exposes block entity data only through readBlockNbt (#555); the other fake host puts it on readBlock.
it.each([["macro-arguments", "readBlock"], ["macro-arguments", "readBlockNbt"], ["storage-macro", "readBlock"]])("%s matches the Java golden states (block data from %s)", (id, blockData) => {
  const scenario = scenarios.find(s => s.id === `datapack/${id}`)!;
  const golden = readGolden(scenario)!;
  const marker: RuntimeEntity = {
    id: "marker-1", type: "minecraft:marker", tags: ["macro_source"], position: [8, -60, 8],
    dimension: "minecraft:overworld", rotation: [0, 0], eyeHeight: 0,
  };
  const host: ExecutionHost = {
    entities: () => id === "macro-arguments" ? [marker] : [],
    readEntityField: (entity, key) => {
      if (entity !== marker.id) return;
      if (key !== "data") return {};
      const tag = parseSnbt("{value:42}");
      if (tag.type === "compound") return {value: tag};
    },
    readBlock: (dimension, position) => {
      if (dimension === marker.dimension && position.join(" ") === "9 -60 8") {
        return {kind: "block", id: "minecraft:chest", tag: false, states: {}, ...blockData === "readBlock" && {nbt: parseSnbt(`{CustomName:'"chest"'}`)}};
      }
    },
    ...blockData === "readBlockNbt" && {
      readBlockNbt: (dimension: string, position: readonly number[]) => {
        if (dimension !== marker.dimension || position.join(" ") !== "9 -60 8") return;
        const tag = parseSnbt("{x:9,y:-60,z:8,Items:[]}");
        if (tag.type === "compound") return tag;
      },
    },
  };
  const state = new RuntimeState(host);
  const parse = (source: string) => {
    const parsed = parser.parse(source);
    if (!parsed.ok) throw Error(parsed.error.message);
    const normalized = normalizeCommandIR(toCommandIR(source, parsed.nodes), golden.java);
    if (!normalized.ok) throw Error(normalized.reason);
    return normalized.ir;
  };
  for (const [name, lines] of Object.entries(scenario.datapack!.functions)) {
    state.functions.set(name, lines.map(line => {
      if (!line.startsWith("$")) return parse(line);
      const result = compileMacroTemplate(parser, line, golden.java);
      if (!result.ok) throw Error(`${line}: ${result.reason}`);
      const decoded = deserializeCommandIR(serializeCommandIR({grammarVersion: golden.java, textFormat: "snbt", ir: result.ir}));
      if (!decoded.ok) throw Error(decoded.diagnostic);
      return decoded.document.ir;
    }));
  }
  const run = (line: string) => executeCommand(state, parse(line));
  for (const line of scenario.setup) {
    // The marker and chest setup is supplied by the fake host's world data above.
    if (id === "macro-arguments" && /^(summon marker|setblock|data merge block) /.test(line)) continue;
    expect(run(line), line).toMatchObject({success: true});
  }
  for (const action of scenario.actions) {
    if (!("run" in action)) throw Error("unexpected action");
    // A function that ends without `return` completes with no result (#468).
    const result = run(action.run);
    expect(isNoResult(result) || result.success, action.run).toBe(!action.run.includes("{other:1}"));
  }
  const actual = {
    ...(scenario.observe.scores && {scores: Object.fromEntries(scenario.observe.scores.map(key =>
      [key, Object.fromEntries(state.scores.objectives.get(key) ?? [])]))}),
    storage: Object.fromEntries(scenario.observe.storage!.map(key => [key, nbtToPlain(state.storage.get(key))])),
  };
  expect(actual).toEqual(golden.state);
  for (const version of ["1.20.6", "1.21.4", "1.21.11", "26.2"]) {
    expect(actual, `Java ${version} golden state`).toEqual(readGolden(scenario, undefined, version)!.state);
  }
});

it("diagnoses holes in literals, across argument boundaries and in mapped IDs", () => {
  // `tp <destination>` and `tp <location>` both end the line, so the value alone picks the branch.
  expect(compileMacroTemplate(parser, "$tp @s $(where)", "26.3"))
    .toMatchObject({ok: false, reason: expect.stringContaining("command shape")});
  expect(compileMacroTemplate(parser, "$attribute @s minecraft:armor modifier value get a:$(id)", "26.3")).toMatchObject({ok: true});
  // Resource locations other than bossbar, storage and attribute modifier IDs may name registry entries that need a mapping.
  expect(compileMacroTemplate(parser, "$place template a:$(id)", "26.3"))
    .toMatchObject({ok: false, reason: expect.stringContaining("ID mapping")});
  expect(compileMacroTemplate(parser, "$scoreboard players set $(holder_and_objective) 1", "26.3"))
    .toMatchObject({ok: false, reason: expect.stringContaining("argument boundary")});
  expect(compileMacroTemplate(parser, "$setblock ~ ~ ~ $(block)", "26.3"))
    .toMatchObject({ok: false, reason: expect.stringContaining("ID mapping")});
});

it.each([
  ["$execute rotated $(rot) positioned $(pos) run data modify storage demo:out values set value {tag:probe.$(id)}",
    '{rot:"10 20",pos:"2 3 4",id:"mixed"}', ["minecraft:rotation", "minecraft:vec3", "minecraft:nbt_tag"],
    "execute rotated 10 20 positioned 2 3 4 run data modify storage demo:out values set value {tag:probe.mixed}"],
  ["$tp @s ^$(x) ^ ^$(z)", "{x:2,z:3}", ["minecraft:vec3"], "tp @s ^2 ^ ^3"],
  ["$forceload add ~$(x) ~$(z)", "{x:2,z:3}", ["minecraft:column_pos"], "forceload add ~2 ~3"],
] as const)("fits and expands each hole in %s", (source, args, types, expanded) => {
  const result = compileMacroTemplate(parser, source, "26.3");
  if (!result.ok) throw Error(result.reason);
  expect(result.ir.macro?.arguments.map(argument => argument.parser)).toEqual(types);
  const input = parseSnbt(args);
  if (input.type !== "compound") throw Error("expected a compound");
  expect(expandMacro(result.ir, input)).toMatchObject({ok: true, ir: {source: expanded}});
});

it("rejects missing keys and invalid values before any function line runs", () => {
  const parse = (source: string) => {
    const result = parser.parse(source);
    if (!result.ok) throw Error(result.error.message);
    return toCommandIR(source, result.nodes);
  };
  const diagnostics: string[] = [];
  const state = new RuntimeState({entities: () => [], readBlock: () => undefined, functionFailure: (id, line, error) => { if (line === 0) diagnostics.push(`function ${id}: ${error}`); }});
  const template = compileMacroTemplate(parser, "$scoreboard players set #$(holder) demo $(score)", "26.3");
  if (!template.ok) throw Error(template.reason);
  state.functions.set("demo:macro", [parse("scoreboard objectives add demo dummy"), template.ir]);
  const run = (command: string) => executeCommand(state, parse(command));
  expect(executeCommand(state, template.ir)).toEqual({success: false, error: "macro requires function arguments"});
  expect(run("function demo:macro")).toEqual({success: false, error: "missing macro argument 'holder'"});
  expect(run('function demo:macro {holder:"a b",score:3}')).toMatchObject({success: false});
  expect(run('function demo:macro {holder:"a",score:2147483648L}')).toMatchObject({success: false});
  expect(state.scores.objectives.has("demo")).toBe(false);
  expect(run('function demo:macro {holder:"a",score:3}')).toEqual({success: false, error: "no result"});
  expect(state.scores.get("#a", "demo")).toBe(3);
  expect(diagnostics).toEqual([
    "function demo:macro: missing macro argument 'holder'",
    expect.stringMatching(/^function demo:macro: /),
    expect.stringMatching(/^function demo:macro: /),
  ]);
});

it("runs the #373 hole shapes like the Java golden state, except for the diagnosed values", () => {
  const scenario = scenarios.find(s => s.id === "datapack/macro-shapes")!;
  const golden = readGolden(scenario)!;
  const stand = (id: string, tag: string, position: [number, number, number]): RuntimeEntity => ({
    id, type: "minecraft:armor_stand", tags: [tag], position, dimension: "minecraft:overworld", rotation: [0, 0], eyeHeight: 0,
  });
  const entities = [stand("shape-1", "shape", [8, -60, 8]), stand("shape-2", "shape", [8, -60, 8]), stand("mover", "mover", [10, -60, 10])];
  // Lines without a runtime family reach the host as Java text; their effects are the host's (#374).
  const native: string[] = [];
  const diagnostics: string[] = [];
  const host: ExecutionHost = {
    entities: () => entities,
    readBlock: () => undefined,
    runNative: (command, _context, source) => {
      native.push(source);
      // The host supplies native effects; the BDS scenario checks actual tag and teleport behavior (#452).
      if (command.name === "tp") {
        const position = command.nodes.find(node => node.name === "location")?.value;
        if (position?.kind === "coordinates") entities[2]!.position = position.coordinates.map(c => c.value) as [number, number, number];
      }
      return {success: true, result: 1};
    },
    functionFailure: (id, line, error) => { if (line === 0) diagnostics.push(`function ${id}: ${error}`); },
  };
  const state = new RuntimeState(host);
  const parse = (source: string) => {
    const parsed = parser.parse(source);
    if (!parsed.ok) throw Error(parsed.error.message);
    const normalized = normalizeCommandIR(toCommandIR(source, parsed.nodes), golden.java);
    if (!normalized.ok) throw Error(normalized.reason);
    return normalized.ir;
  };
  for (const [name, lines] of Object.entries(scenario.datapack!.functions)) {
    state.functions.set(name, lines.map(line => {
      if (!line.startsWith("$")) return parse(line);
      const result = compileMacroTemplate(parser, line, golden.java);
      if (!result.ok) throw Error(`${line}: ${result.reason}`);
      const decoded = deserializeCommandIR(serializeCommandIR({grammarVersion: golden.java, textFormat: "snbt", ir: result.ir}));
      if (!decoded.ok) throw Error(decoded.diagnostic);
      return decoded.document.ir;
    }));
  }
  for (const line of scenario.setup) {
    // The fake host supplies the summoned armor stands above.
    if (line.startsWith("summon ")) continue;
    expect(executeCommand(state, parse(line)), line).toMatchObject({success: true});
  }
  for (const action of scenario.actions) {
    if (!("run" in action)) throw Error("unexpected action");
    executeCommand(state, parse(action.run));
  }
  const actual = {
    scores: Object.fromEntries(scenario.observe.scores!.map(key => [key, Object.fromEntries(state.scores.objectives.get(key) ?? [])])),
    storage: Object.fromEntries(scenario.observe.storage!.map(key => [key, nbtToPlain(state.storage.get(key))])),
  };
  // Java reads these values with a different number of arguments or another branch. The template keeps one
  // shape, so the runtime fails the instantiation and reports it (docs/research/macro-template-coverage.md).
  const diagnosed = {
    "#team_add": "macro value changes argument boundaries",
    "#storage_path": "macro value changes argument boundaries",
    "#positioned": "macro value matches a literal and changes command shape",
  };
  const expected = structuredClone(golden.state) as {scores: Record<string, Record<string, number>>; storage: unknown};
  for (const holder of Object.keys(diagnosed)) expected.scores.ran![holder]! -= 1;
  expected.scores.hits!["#storage_path"] = 3;
  expect(actual).toEqual({scores: expected.scores, storage: expected.storage});
  expect(diagnostics).toEqual([
    expect.stringMatching(/^function m2:shapes\/entity_single: invalid macro argument \(minecraft:entity\)/),
    expect.stringContaining(`function m2:shapes/team_add: ${diagnosed["#team_add"]}`),
    expect.stringContaining(`function m2:shapes/storage_path: ${diagnosed["#storage_path"]}`),
    expect.stringMatching(/^function m2:shapes\/storage_id: invalid macro argument \(minecraft:resource_location\)/),
    expect.stringContaining(`function m2:shapes/positioned: ${diagnosed["#positioned"]}`),
    // Java also fails this one: `tp <targets> <destination>` cannot take the coordinates that follow.
    expect.stringMatching(/^function m2:shapes\/tp_location: invalid macro argument \(minecraft:vec3\)/),
  ]);
  expect(native).toEqual([
    "tag @e[tag=shape] add tagged", "team add shape_a",
    "tp @e[tag=mover] 12 -60 12", "tp @e[tag=mover] 14 -60 14",
  ]);
});

it("reads function entity arguments through the virtual NBT layer and diagnoses unreadable paths (#465)", () => {
  const parse = (source: string) => {
    const result = parser.parse(source);
    if (!result.ok) throw Error(result.error.message);
    return toCommandIR(source, result.nodes);
  };
  const marker = (id: string, tag: string): RuntimeEntity => ({
    id, type: "minecraft:marker", tags: [tag], position: [8, -60, 8], dimension: "minecraft:overworld", rotation: [0, 0], eyeHeight: 0,
  });
  const entities = [marker("board", "q_board"), marker("extra-1", "twin"), marker("extra-2", "twin")];
  const data = parseSnbt('{quest:{name:"bonus",reward:7}}');
  const reads: string[] = [];
  const state = new RuntimeState({
    entities: () => entities,
    readBlock: () => undefined,
    readEntityField: (id, key) => {
      reads.push(`${id}.${key}`);
      if (key === "data" && data.type === "compound") return {value: data};
      return {};
    },
  });
  const template = (line: string) => {
    const result = compileMacroTemplate(parser, line, "26.3");
    if (!result.ok) throw Error(result.reason);
    return result.ir;
  };
  state.functions.set("m2:bonus", [
    parse("scoreboard objectives add quest dummy"),
    template("$scoreboard players set #$(name) quest $(reward)"),
  ]);
  const run = (command: string) => executeCommand(state, parse(command));
  expect(run("function m2:bonus with entity @e[type=minecraft:marker,tag=q_board,limit=1] data.quest")).toEqual({success: false, error: "no result"});
  expect(state.scores.get("#bonus", "quest")).toBe(7);
  expect(reads).toEqual(["board.data"]);
  expect(run("function m2:bonus with entity @e[tag=q_board,limit=1]"))
    .toEqual({success: false, error: "unsupported entity NBT: reading an entity's whole NBT is not supported"});
  expect(run("function m2:bonus with entity @e[tag=q_board,limit=1] Brain.memories"))
    .toMatchObject({success: false, error: expect.stringMatching(/^unsupported entity NBT: entity NBT path Brain\.memories is not supported/)});
  expect(run("function m2:bonus with entity @e[tag=twin,limit=1] data.missing"))
    .toEqual({success: false, error: "function argument path must select one compound"});
  expect(run("function m2:bonus with entity @e[tag=nobody,limit=1] data.quest")).toEqual({success: false, error: "no entity was found"});
});
