// `execute on target|attacker` of interactions (#1064): what can execute a line, followed through a whole pack with the
// fixed Java grammar, and what the runtime does with the host's answer. Real clicks: interaction-relations.servers.test.ts.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CommandParser, compileMacroTemplate, executeCommand, executorKinds, followExecutor, functionExecutors, MappingLookup, RuntimeState, serializeCommandIR, setIrTextFormat, toCommandIR,
  type CommandBlockInfo, type CommandIR, type CommandTreeNode, type ExecutionHost, type RuntimeEntity,
} from "@je2be/core";
import { clickRelationDiagnostics, compileRuntimeChain } from "@je2be/converter";
import { paths } from "./paths.ts";

describe.skipIf(!existsSync(paths.commandsReport))("click relations", () => {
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
  const encode = (ir: CommandIR) => serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir});
  /** Lines stay serialized, as the converter holds them, so the searches that skip lines are tested too (#936). */
  const load = (functions: Record<string, string[]>, tags: Record<string, string[]> = {}) => {
    const state = new RuntimeState();
    for (const [id, lines] of Object.entries(functions)) state.functions.setEncoded(id, lines.map(line => encode(parse(line))));
    for (const [id, ids] of Object.entries(tags)) state.functionTags.set(id, ids);
    return state;
  };
  const {none, interaction, player, unknown} = executorKinds;
  const sites = (line: string, kinds: number = unknown) => followExecutor(parse(line), kinds).sites.map(site => `${site.relation} ${site.verdict}`);

  it("settles the executor within a line", () => {
    for (const line of [
      "execute as @e[type=interaction] on target run say a", "execute as @e[type=minecraft:interaction,tag=a] on attacker run say a",
      "execute as @e[tag=a] if entity @s[type=interaction] on target run say a", "execute as @n[nbt={interaction:{}}] on target run say a",
      "execute as @e[nbt={attack:{}}] on attacker run say a", "execute if data entity @s attack on attacker run say a",
      "execute if data entity @s interaction.player on target run say a", "execute unless entity @s[type=!interaction] on target run say a",
      "execute as @e[type=interaction] run return run execute on target run say a", "execute as @a on target run say a",
      "execute as @e[type=interaction] on target as @e[type=interaction] on attacker run say a",
      "$execute as @e[type=interaction] on target run say $(x)",
    ]) expect(sites(line), line).toEqual([]);
    expect(sites("execute on target on attacker run say a", none)).toEqual([]);
  });

  it("keeps lines open whose executor is not fixed, and tells mobs apart", () => {
    for (const [line, verdict] of [
      ["execute on target run say a", "target unresolved"], ["execute as @e[tag=a] on target run say a", "target unresolved"],
      ["execute as @e[type=!interaction] on target run say a", "target unresolved"],
      ["execute as @e[nbt=!{interaction:{}}] on target run say a", "target unresolved"],
      ["execute as @e[type=#minecraft:skeletons] on attacker run say a", "attacker unresolved"],
      ["execute if entity @e[type=interaction] on target run say a", "target unresolved"],
      ["execute as @e[type=zombie] on target run say a", "target unsupported"], ["execute as @a on attacker run say a", "attacker unsupported"],
      ["execute as @e[type=interaction] on target on attacker run say a", "attacker unsupported"],
      ["$execute as @e[type=$(type)] on target run say a", "target unresolved"],
    ] as const) expect(sites(line), line).toEqual([verdict]);
  });

  it("follows calls, tags, schedules, macros and clicks to each function", () => {
    const state = load({
      "t:tick": ["execute as @e[type=interaction] if data entity @s interaction run function #t:clicked", "schedule function t:later 1t"],
      "t:clicked": ["function t:deep", "execute if function t:check run say a"],
      "t:deep": ["execute on target run say a"], "t:check": ["execute on target run return 1"],
      "t:later": ["execute on target run say a"],
      "t:mixed": ["execute on target run say a"], "t:mixer": ["execute as @e[type=interaction] run function t:mixed", "execute as @e[type=cow] run function t:mixed"],
      "t:macro": ["$execute as @e[type=interaction] run function t:pick/$(x)"], "t:pick/one": ["execute on target run say a"],
      "t:loop_a": ["function t:loop_b"], "t:loop_b": ["function t:loop_a", "execute on target run say a"],
      "t:orphan": ["execute on target run say a"], "t:block": ["execute on attacker run say a"],
      "t:reward": ["execute on target run say a"],
    }, {"minecraft:tick": ["t:tick"], "t:clicked": ["t:clicked"]});
    state.advancements.setDefinitions(new Map([["t:a", {criteria: ["a"], requirements: [["a"]], reward: "t:reward"}]]));
    const roots = [{ir: parse("execute as @e[type=interaction] run function t:block"), kinds: none}];
    const executors = functionExecutors(state, roots);
    expect(Object.fromEntries(["t:tick", "t:clicked", "t:deep", "t:check", "t:later", "t:pick/one", "t:orphan", "t:block", "t:reward", "t:loop_b"].map(id => [id, executors.get(id)])))
      .toEqual({"t:tick": none, "t:clicked": interaction, "t:deep": interaction, "t:check": interaction, "t:later": none, "t:pick/one": interaction,
        "t:orphan": unknown, "t:block": interaction, "t:reward": player, "t:loop_b": unknown});

    const where = new Map([...state.functions.keys()].map(id => [id, {pack: "p", path: id}]));
    const reported = (given: typeof roots | undefined) => clickRelationDiagnostics(state, where, () => given).map(({path, reason}) => `${path} ${reason}`).sort();
    const open = ["t:loop_b:2 execute on target unsupported", "t:mixed:1 execute on target unsupported", "t:orphan:1 execute on target unsupported"];
    expect(reported(roots)).toEqual(open);
    // Without the world's commands, any function might be called by one.
    expect(reported(undefined)).toEqual(expect.arrayContaining([...open, "t:block:1 execute on attacker unsupported", "t:deep:1 execute on target unsupported"]));
    expect(reported([...roots, {ir: parse("execute as @e run function t:block"), kinds: none}])).toContain("t:block:1 execute on attacker unsupported");
  });

  it("gives a clicked command the player who clicks", () => {
    const state = load({"t:show": ["tellraw @a \"x\""], "t:hit": ["execute on attacker run say a"]});
    const show = state.functions.get("t:show")![0]!;
    const text = show.command!.nodes.find(node => node.value?.kind === "text")!.value as {clicks?: unknown};
    text.clicks = {chat: "x", choices: [{label: "x", permission: "operator", command: serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: parse("function t:hit")})}]};
    expect(functionExecutors(state, []).get("t:hit")).toBe(player);
    state.functions.setEncoded("t:show", [encode(show)]);
    expect(functionExecutors(state, []).get("t:hit")).toBe(player);
  });

  it("keeps a chain running when only the executor is open, and reports the block", () => {
    const mappings = new MappingLookup(JSON.parse(readFileSync(paths.mappings, "utf8")));
    const compile = (...commands: string[]) => {
      const blocks = commands.map((command, z): CommandBlockInfo => ({dimension: "minecraft:overworld", pos: [0, 0, z], kind: z ? "chain" : "impulse", facing: "south", conditional: false, auto: true, command}) as CommandBlockInfo);
      const state = load({"t:hit": ["execute on target run scoreboard players set #a t 1"]});
      const result = compileRuntimeChain(blocks as [CommandBlockInfo, ...CommandBlockInfo[]], {parser, mappings, blockDefaults: () => undefined}, "26.3", "snbt", state, new Map());
      return "reason" in result ? result.reason : {skipped: result.skipped.map(s => s.reason), unresolved: result.unresolved.map(s => s.reason)};
    };
    const score = "run scoreboard players set #a t 1", error = "unsupported execute on target (stable Script API)";
    expect(compile(`execute as @e[type=interaction] on target ${score}`)).toEqual({skipped: [], unresolved: []});
    expect(compile("execute as @e[type=interaction] run function t:hit")).toEqual({skipped: [], unresolved: []});
    expect(compile(`execute as @e[tag=a] on target ${score}`)).toEqual({skipped: [], unresolved: [error]});
    expect(compile(`execute as @e[type=zombie] on target ${score}`)).toBe(error);
    expect(compile("scoreboard players set #b t 1", `execute as @e[type=zombie] on target ${score}`)).toEqual({skipped: [error], unresolved: []});
  });

  it("moves only the executor, and fails the line when the host cannot tell", () => {
    const entity = (id: string, type: string, x: number): RuntimeEntity => ({id, type, tags: [], position: [x, 0, 0], rotation: [0, 0], dimension: "minecraft:overworld", boundingBox: {min: [x, 0, 0], max: [x, 1, 0]}, eyeHeight: 1}) as unknown as RuntimeEntity;
    const all = [entity("click", "minecraft:interaction", 1), entity("empty", "minecraft:interaction", 2), entity("who", "minecraft:player", 9), entity("cow", "minecraft:cow", 3)];
    const state = load({});
    state.scores.addObjective("t");
    state.host = {
      entities: () => all, entityById: id => all.find(one => one.id === id), readBlock: () => undefined,
      relatedEntities: (id, relation) => id === "cow" ? undefined : id === "click" && relation === "target" ? ["who"] : [],
    } as ExecutionHost;
    const run = (line: string) => executeCommand(state, parse(line));
    expect(run("execute as @e[type=interaction] positioned 5 6 7 on target if entity @s[type=player] positioned ~1 ~ ~ if entity @e[type=player,x=9,y=0,z=0,distance=..1] run scoreboard players add #n t 1")).toMatchObject({success: true});
    expect(run("execute as @e[type=interaction] at @s on target if entity @e[type=interaction,distance=..0.1] run scoreboard players add #at t 1")).toMatchObject({success: true});
    expect([state.scores.get("#n", "t"), state.scores.get("#at", "t")]).toEqual([1, 1]);
    expect(run("execute as @e[type=interaction] on attacker run scoreboard players add #n t 1")).toMatchObject({success: false, error: "no execution targets"});
    expect(run("execute on target run scoreboard players add #n t 1")).toMatchObject({success: false, error: "no execution targets"});
    for (const relation of ["target", "attacker"]) expect(run(`execute as @e on ${relation} run scoreboard players add #n t 1`))
      .toEqual({success: false, error: `unsupported execute on ${relation} (stable Script API)`});
    expect(state.scores.get("#n", "t")).toBe(1);
  });
});
