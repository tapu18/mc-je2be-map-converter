// `NoAI` works on copper golems and some other walking mobs only (#1179, #1295): which lines the converter knows to address one,
// and which keep their warning.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CommandParser, compileMacroTemplate, executorKinds, executorRejections, MappingLookup, RuntimeState, serializeCommandIR, setIrTextFormat, toCommandIR, type CommandBlockInfo, type CommandIR, type CommandTreeNode,
} from "@je2be/core";
import { classifyReason, compileRuntimeChain, executorDiagnostics } from "@je2be/converter";
import { paths } from "./paths.ts";

describe.skipIf(!existsSync(paths.commandsReport))("NoAI of copper golems and other mobs Bedrock can stop", () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt", version: "26.3"});
  const parse = (line: string): CommandIR => {
    if (line.startsWith("$")) {
      const template = compileMacroTemplate(parser, line, "26.3");
      if (!template.ok) throw Error(`${line}: ${template.reason}`);
      return template.ir;
    }
    const parsed = parser.parse(line);
    if (!parsed.ok) throw Error(`${line}: ${parsed.error.message}`);
    const ir = toCommandIR(line, parsed.nodes);
    setIrTextFormat(ir, "snbt");
    return ir;
  };
  const load = (functions: Record<string, string[]>) => {
    const state = new RuntimeState();
    for (const [id, lines] of Object.entries(functions)) state.functions.setEncoded(id, lines.map(line => serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: parse(line)})));
    return state;
  };
  type Saved = {type: string; tags: string[]}[];
  const diagnose = (functions: Record<string, string[]>, {commands = [], saved = []}: {commands?: string[] | undefined; saved?: Saved} = {}) => {
    const state = load(functions);
    return executorDiagnostics(state, new Map(Object.keys(functions).map(id => [id, {pack: "p", path: id}])), () => commands.map(line => ({ir: parse(line), kinds: executorKinds.none})), () => saved);
  };
  const reported = (...args: Parameters<typeof diagnose>) => diagnose(...args).filter(({reason}) => reason !== "copper golem stop approximated").map(({path}) => path);

  it("settles the target within a line", () => {
    const open = (line: string) => executorRejections(parse(line)).length;
    for (const line of [
      "data modify entity @e[type=copper_golem,limit=1] NoAI set value 1b", "execute as @e[type=minecraft:copper_golem] run data merge entity @s {NoAI:1b}",
      "execute as @e[type=copper_golem] unless data entity @s NoAI run say a", "execute as @e if entity @s[type=copper_golem] run data remove entity @s NoAI",
      "execute as @e unless entity @s[type=!copper_golem] run data remove entity @s NoAI", "execute summon copper_golem run data modify entity @s NoAI set value 1b",
      "execute as @e[type=copper_golem] store result entity @s NoAI byte 1 run time query gametime", "data modify entity @s weather_state set value \"exposed\"",
      "$execute as @e[type=copper_golem] run data modify entity @s NoAI set value $(x)",
      // `summon` reports its own NBT; its entity type argument is named `entity` too.
      "summon chicken ~ ~ ~ {NoAI:1b}", "execute as @e run summon zombie ~ ~ ~ {NoAI:1b}",
      // #1295
      "execute as @e[type=cat] run data merge entity @s {NoAI:1b}", "data modify entity @n[type=minecraft:villager] NoAI set value 1b",
      "execute as @e unless entity @s[type=!cat] run data remove entity @s NoAI", "execute summon pig run data modify entity @s NoAI set value 1b",
    ]) expect(open(line), line).toBe(0);
    for (const line of [
      "data modify entity @s NoAI set value 1b", "execute as @e[type=zombie] run data merge entity @s {NoAI:1b}", "execute as @e[tag=a] unless data entity @s NoAI run say a",
      "execute if entity @e[type=copper_golem] run data modify entity @s NoAI set value 1b", "data modify entity @s {} merge value {NoAI:1b}", "execute if data entity @s {NoAI:1b} run say a",
      "data modify storage a:b c set from entity @n[type=!copper_golem] NoAI", "execute store result entity @s NoAI byte 1 run time query gametime",
      "$execute as @e[type=$(type)] run data modify entity @s NoAI set value 1b", "execute as @e[type=copper_golem] run data modify entity @n[type=zombie] NoAI set value 1b",
      // `type=!cat` leaves the other mobs Bedrock can stop, and others.
      "execute as @e[type=!cat] run data modify entity @s NoAI set value 1b", "execute as @e[type=cat] unless entity @s[type=cat] run data modify entity @n[type=bat] NoAI set value 1b",
    ]) expect(open(line), line).toBe(1);
  });

  /** The shape of the map of #901: the golem is summoned by one function and only its tag is used by the others. */
  const golem = {
    "t:make": ["execute at @e[tag=spot] run summon copper_golem ~ ~ ~ {Tags:[room,moon.golem],Invulnerable:true}", "schedule function t:rust 20s"],
    "t:rust": ["execute as @e[tag=moon.golem] at @s run data modify entity @s weather_state set value \"oxidized\""],
    "t:check": ["execute as @e[tag=moon.golem] at @s unless data entity @s NoAI run function t:moon.golem/held"],
    "t:moon.golem/held": ["execute if entity @s[distance=5..] run data modify entity @s NoAI set value true"],
  };

  it("knows a golem by a tag that only golems are given", () => {
    const stops = (diagnostics: ReturnType<typeof diagnose>) => diagnostics.map(({path, reason}) => `${path} ${reason}`);
    // Bedrock differs only in a delivery that has begun (#1136).
    expect(stops(diagnose(golem))).toEqual(["t:moon.golem/held:1 copper golem stop approximated"]);
    expect(classifyReason("datapack", "copper golem stop approximated")).toMatchObject({code: "DP_COPPER_GOLEM_STOP"});
    expect(reported(golem, {commands: ["kill @e[tag=moon.golem]", "tag @e[tag=moon.golem] remove moon.golem"], saved: [{type: "minecraft:cow", tags: ["room"]}, {type: "minecraft:copper_golem", tags: ["moon.golem"]}]})).toEqual([]);
  });

  it("keeps the warning when anything else may hold the tag or run the line", () => {
    const both = ["t:check:1", "t:moon.golem/held:1"];
    const others: Parameters<typeof diagnose>[1][] = [
      {saved: [{type: "minecraft:zombie", tags: ["moon.golem"]}]},
      ...["summon zombie ~ ~ ~ {Tags:[\"moon.golem\"]}", "summon copper_golem ~ ~ ~ {Tags:[moon.golem],Passengers:[{id:zombie,Tags:[moon.golem]}]}", "tag @p add moon.golem",
        "data modify entity @n[type=zombie] Tags append value \"moon.golem\"", "data modify entity @n[type=zombie] Tags set from storage a:b c",
        "give @p zombie_spawn_egg[entity_data={id:\"zombie\",Tags:[moon.golem]}]"].map(line => ({commands: [line]})),
    ];
    for (const other of others) expect(reported(golem, other), JSON.stringify(other)).toEqual(both);
    for (const line of ["$tag @s add $(tag)", "$tag @s add moon.$(tag)", "$summon zombie ~ ~ ~ {Tags:[\"$(tag)\"]}"]) expect(reported({...golem, "t:macro": [line]}), line).toEqual(both);
    for (const line of ["$tag @s add sun.$(tag)", "$summon zombie ~ ~ ~ {Tags:[a],Rotation:[$(yaw)f,0f]}"]) expect(reported({...golem, "t:macro": [line]}), line).toEqual([]);
    // Called for another entity too.
    expect(reported(golem, {commands: ["execute as @e[type=zombie] run function t:moon.golem/held"]})).toEqual(["t:moon.golem/held:1"]);
    // Without the world's commands nothing is known about the tag.
    const state = load(golem);
    expect(executorDiagnostics(state, new Map(Object.keys(golem).map(id => [id, {pack: "p", path: id}])), () => undefined).map(({path}) => path)).toEqual(both);
  });

  it("knows a cat or a villager by its tag, without the delivery warning of golems (#1295)", () => {
    const pets = {
      "t:make": ["summon cat ~ ~ ~ {Tags:[still]}", "summon villager ~ ~ ~ {Tags:[still]}"],
      "t:hold": ["execute as @e[tag=still] run data modify entity @s NoAI set value 1b"],
    };
    expect(diagnose(pets)).toEqual([]);
    expect(diagnose(pets, {saved: [{type: "minecraft:cat", tags: ["still"]}]})).toEqual([]);
    // A golem among them brings the delivery warning back.
    expect(diagnose(pets, {saved: [{type: "minecraft:copper_golem", tags: ["still"]}]}).map(({reason}) => reason)).toEqual(["copper golem stop approximated"]);
    expect(diagnose(pets, {saved: [{type: "minecraft:bat", tags: ["still"]}]}).map(({path, reason}) => `${path} ${reason}`)).toEqual(["t:hold:1 entity NBT unsupported"]);
  });

  it("reports the remaining lines as DP_ENTITY_NBT", () => {
    const diagnostics = diagnose({"t:a": ["say a", "execute as @e[type=guardian,tag=race] run data modify entity @s NoAI set value 1b"]});
    expect(diagnostics).toEqual([expect.objectContaining({path: "t:a:2", reason: "entity NBT unsupported", error: expect.stringContaining("NoAI: ")})]);
    expect(classifyReason("datapack", diagnostics[0]!.reason)).toMatchObject({code: "DP_ENTITY_NBT"});
  });

  it("runs a chain that stops a golem, and reports one that stops another mob", () => {
    const mappings = new MappingLookup(JSON.parse(readFileSync(paths.mappings, "utf8")));
    const compile = (command: string) => {
      const block = {dimension: "minecraft:overworld", pos: [0, 0, 0], kind: "impulse", facing: "south", conditional: false, auto: true, command} as CommandBlockInfo;
      const result = compileRuntimeChain([block], {parser, mappings, blockDefaults: () => undefined}, "26.3", "snbt", load({}), new Map());
      return "reason" in result ? result.reason : {skipped: result.skipped.map(s => s.reason), unresolved: result.unresolved.map(s => s.reason)};
    };
    const error = "unsupported entity NBT: NoAI: there is no generic setter to disable mob AI";
    expect(compile("execute as @e[type=copper_golem] run data modify entity @s NoAI set value 1b")).toEqual({skipped: [], unresolved: []});
    expect(compile("execute as @e[tag=a] run data modify entity @s NoAI set value 1b")).toEqual({skipped: [], unresolved: [error]});
    expect(compile("execute as @e[type=zombie] run data modify entity @s NoAI set value 1b")).toBe(error);
  });
});
