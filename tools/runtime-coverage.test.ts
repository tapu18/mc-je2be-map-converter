import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { chainHostProfile, CommandParser, functionHostProfile, MappingLookup, type CommandTreeNode, type HostProfile, type RewriteContext } from "@je2be/core";
import { coverageProfile, runtimeCommandBreakdown, runtimeCommandCoverage, runtimeDefinitionCoverage, runtimeReasons } from "./runtime-coverage.ts";
import { featureStatusLinkProblems, featureStatusPath, featureStatusPlans, featureStatusProblems, ownerIssues, ownerProblems, type OwnerIssue } from "./runtime-coverage-owners.ts";
const arg = (parser: string, children?: CommandTreeNode["children"]): CommandTreeNode => ({type: "argument", parser, ...(children ? {children} : {executable: true})});
const lit = (children: NonNullable<CommandTreeNode["children"]>): CommandTreeNode => ({type: "literal", children});
const context: RewriteContext = {
  parser: new CommandParser({type: "root", children: {
    function: lit({name: arg("minecraft:function")}),
    say: lit({message: arg("minecraft:message")}),
    kill: lit({targets: arg("minecraft:entity")}),
    tag: lit({targets: arg("minecraft:entity", {add: lit({name: arg("brigadier:string")}), list: {type: "literal", executable: true}})}),
    effect: lit({give: lit({targets: arg("minecraft:entity", {effect: arg("minecraft:resource")})})}),
    tp: lit({targets: arg("minecraft:entity", {location: arg("minecraft:vec3"), destination: arg("minecraft:entity")})}),
    data: lit({get: lit({entity: lit({target: arg("minecraft:entity", {path: arg("minecraft:nbt_path")})})})}),
    execute: lit({as: lit({targets: arg("minecraft:entity", {run: {type: "literal", redirect: ["function"]}})})}),
  }}, {textFormat: "snbt", version: "26.3"}),
  mappings: new MappingLookup({schemaVersion: 1, source: {repository: "fixture", revision: "fixture", javaVersion: "test", bedrockVersion: "test", sha256: {}}, blocks: [], items: []}),
  blockDefaults: () => undefined,
};
const toExecute = (parser: string, children?: CommandTreeNode["children"]): CommandTreeNode => ({type: "argument", parser, ...(children ? {children} : {redirect: ["execute"], executable: true})});
const steps: RewriteContext = {...context, parser: new CommandParser({type: "root", children: {
  say: lit({message: arg("minecraft:message")}),
  execute: lit({
    run: {type: "literal"},
    if: lit({
      blocks: lit({start: arg("minecraft:block_pos", {end: arg("minecraft:block_pos", {destination: arg("minecraft:block_pos", {all: {type: "literal", executable: true, redirect: ["execute"]}})})})}),
      loaded: lit({pos: toExecute("minecraft:block_pos")}),
    }),
    positioned: lit({over: lit({heightmap: toExecute("minecraft:heightmap")})}),
    on: lit({target: {type: "literal", redirect: ["execute"]}}),
  }),
}}, {textFormat: "snbt", version: "26.3"})};
/** The bundled function host without some capabilities, as before a host reader is implemented. */
const without = (...members: string[]): HostProfile => ({...functionHostProfile, members: new Set([...functionHostProfile.members].filter(m => !members.includes(m)))});

describe("runtime corpus coverage", () => {
  it("counts a fill whose filter spreads over several Bedrock IDs as delegated (#1085)", () => {
    const row = (java: string, states: Record<string, string>, bedrock: string) => ({java: {id: `minecraft:${java}`, states}, bedrock: {id: `minecraft:${bedrock}`, states: {}}});
    const fill: RewriteContext = {...context,
      parser: new CommandParser({type: "root", children: {fill: lit({from: arg("minecraft:block_pos", {to: arg("minecraft:block_pos", {block: arg("minecraft:block_state", {replace: lit({filter: arg("minecraft:block_predicate")})})})})})}}, {textFormat: "snbt", version: "26.3"}),
      mappings: new MappingLookup({schemaVersion: 1, source: {repository: "fixture", revision: "fixture", javaVersion: "test", bedrockVersion: "test", sha256: {}}, items: [], blocks: [
        row("stone", {}, "stone"), ...["water", "lava"].flatMap(id => [row(id, {level: "0"}, id), row(id, {level: "1"}, `flowing_${id}`)]), ...["0", "1"].map(level => row("light", {level}, `light_block_${level}`)),
      ]})};
    for (const source of ["fn", "cb"] as const) for (const filter of ["water", "lava", "light"]) {
      expect(runtimeCommandCoverage(`fill 0 0 0 1 1 1 stone replace ${filter}`, fill, coverageProfile(source))).toEqual({handled: true, route: "host"});
    }
  });
  it("judges execute steps with the bundled host's capabilities for the row's source (#624)", () => {
    expect(coverageProfile("fn")).toBe(functionHostProfile);
    expect(coverageProfile("cb")).toBe(chainHostProfile);
    const blocks = "execute if blocks ~ ~ ~ ~ ~ ~ ~ ~ ~ all run say x";
    expect(runtimeCommandCoverage(blocks, steps, coverageProfile("fn"))).toEqual({handled: true, route: "host"});
    expect(runtimeCommandCoverage(blocks, steps, coverageProfile("cb"))).toEqual({handled: true, route: "host"});
    // Without a block reader the runtime has no way to evaluate the condition.
    expect(runtimeCommandCoverage(blocks, steps, without("readBlock", "readBlockCandidates"))).toEqual({handled: false, reason: "blockRead"});
    expect(runtimeCommandCoverage("execute if loaded ~ ~ ~", steps)).toEqual({handled: true, route: "core"});
    expect(runtimeCommandCoverage("execute if loaded ~ ~ ~", steps, without("isLoaded"))).toEqual({handled: false, reason: "blockRead"});
    // The bundled host has no heightmap reader.
    expect(runtimeCommandCoverage("execute positioned over world_surface run say x", steps)).toEqual({handled: false, reason: "blockRead"});
    // The runtime rejects execute on target (stable Script API) for every host; coverage used to count it as handled.
    expect(runtimeCommandCoverage("execute on target run say x", steps)).toEqual({handled: false, reason: "execute"});
  });

  it("distinguishes runtime functions from terminal native delegates without resolving private references", () => {
    expect(runtimeCommandCoverage("function private:secret", context)).toEqual({handled: true, route: "core"});
    expect(runtimeCommandCoverage("say private message", context)).toEqual({handled: true, route: "host"});
    expect(runtimeCommandCoverage("kill @e[dx=1]", context)).toEqual({handled: true, route: "host"});
  });
  it("counts BE commands whose selector the runtime resolves as handled (#608)", () => {
    for (const line of ["kill @e[nbt={OnGround:1b}]", "kill @e[predicate=private:p]", "tag @e[nbt={OnGround:1b}] add private",
      "tag @s[predicate=private:p] add private", "effect give @e[predicate=private:p] minecraft:speed",
      "tp @e[nbt={OnGround:1b}] 0 0 0", "tp @s @e[nbt={OnGround:1b},limit=1]"]) {
      expect(runtimeCommandCoverage(line, context), line).toEqual({handled: true, route: "core"});
    }
    expect(runtimeCommandCoverage("tag @e[tag=private] add private", context)).toEqual({handled: true, route: "host"});
    // Still without a receiver: one result over all targets, an effect BE lacks, and unreadable NBT.
    expect(runtimeCommandCoverage("tag @e[nbt={OnGround:1b}] list", context)).toEqual({handled: false, reason: "nativeNoForm"});
    expect(runtimeCommandCoverage("effect give @e[predicate=private:p] minecraft:luck", context)).toEqual({handled: false, reason: "native"});
    expect(runtimeCommandCoverage("tag @e[nbt={PrivateSecret:1b}] add private", context)).toEqual({handled: false, reason: "entityNbt"});
  });
  it("detects unsupported argument NBT even when the grammar accepts the command", () => {
    expect(runtimeCommandCoverage("kill @e[nbt={PrivateSecret:1b}]", context)).toEqual({handled: false, reason: "entityNbt"});
    expect(runtimeCommandCoverage("data get entity @s PrivateSecret", context)).toEqual({handled: false, reason: "entityNbt"});
    expect(runtimeCommandCoverage("data get entity @s Age", context)).toEqual({handled: true, route: "core"});
    expect(runtimeCommandCoverage("kill @e[nbt={Age:1s}]", context)).toEqual({handled: true, route: "core"});
    expect(runtimeCommandCoverage("tag @a[nbt={Inventory:[]}] add private", context)).toEqual({handled: true, route: "core"});
    expect(runtimeCommandCoverage("tag @e[nbt={Inventory:[]}] add private", context)).toEqual({handled: false, reason: "entityNbt"});
    expect(runtimeCommandCoverage("data get entity @e[dx=1,limit=1] Pos", context)).toEqual({handled: true, route: "core"});
    expect(runtimeCommandCoverage("data get entity @e[dx=1,x_rotation=0..90,limit=1] Pos", context)).toEqual({handled: true, route: "core"});
    expect(runtimeCommandCoverage("data get entity @e[x_rotation=0..90,limit=1] Pos", context)).toEqual({handled: true, route: "core"});
  });
  it("never emits parser errors, input names, definition fields or values", () => {
    const result = [runtimeCommandCoverage("private secret", context), runtimeCommandCoverage("$say $(private)", context),
      runtimeCommandCoverage("say private"), runtimeDefinitionCoverage("predicate", {condition: "private:secret"}, context),
      runtimeDefinitionCoverage("advancement", {criteria: {private: {trigger: "private:secret"}}}, context)];
    expect(JSON.stringify(result)).not.toMatch(/private|secret/);
    expect(result).toEqual([{handled: false, reason: "syntax"}, {handled: false, reason: "macro"}, {handled: false, reason: "grammar"}, ["predicate"], ["advancement"]]);
  });
  it("counts one unsupported definition even with multiple unsupported leaves", () => {
    expect(runtimeDefinitionCoverage("predicate", [{condition: "private:one"}, {condition: "private:two"}], context)).toEqual(["predicate"]);
    expect(runtimeDefinitionCoverage("predicate", {condition: "minecraft:random_chance", chance: 0.5}, context)).toEqual([]);
    const entity = (predicate: object) => runtimeDefinitionCoverage("predicate", {condition: "minecraft:entity_properties", entity: "this", predicate}, context);
    expect(entity({equipment: {mainhand: {count: 1}}, effects: {speed: {}}})).toEqual([]);
    expect(entity({equipment: {body: {}}})).toEqual(["predicateEquipment"]);
    expect(entity({equipment: {mainhand: {predicates: {enchantments: []}}}})).toEqual(["predicateEquipment"]);
    expect(entity({equipment: {mainhand: {nbt: "{a:1b}"}}})).toEqual(["predicateEquipment"]);
    expect(entity({equipment: {mainhand: {predicates: {custom_data: {n: 1}}}}})).toEqual(["predicateEquipment"]);
    expect(entity({effects: {glowing: {}}})).toEqual(["predicateEffects"]);
    expect(entity({nbt: "{Item:{components:{\"minecraft:lore\":[]}}}"})).toEqual(["predicate"]);
    expect(runtimeDefinitionCoverage("predicate", {condition: "entity_scores", entity: "this", scores: {a: {min: 0.5}}}, context)).toEqual(["predicateScores"]);
    expect(runtimeDefinitionCoverage("advancement", {criteria: {manual: {trigger: "minecraft:impossible"}}}, context)).toEqual([]);
    expect(runtimeDefinitionCoverage("advancement", null, context)).toEqual(["definitionInvalid"]);
  });
  it("describes a failing row's shape in grammar vocabulary only (#611)", () => {
    const shapes = [
      runtimeCommandBreakdown("data get entity @s PrivateSecret", context),
      runtimeCommandBreakdown("execute on target run say private", steps),
      runtimeCommandBreakdown("kill @e[nbt={PrivateSecret:1b}]", context),
      runtimeCommandBreakdown("data get entity @a[x_rotation=0..90,name=private,limit=1] PrivateSecret", context),
      runtimeCommandBreakdown("$say $(private)", context),
      runtimeCommandBreakdown("private secret", context),
    ];
    expect(JSON.stringify(shapes)).not.toMatch(/private|secret|tag=|nbt=|x_rotation|0\.\.90/i);
    expect(shapes[0]).toEqual({verdict: {handled: false, reason: "entityNbt"}, shape: {modifiers: [], command: "data get entity", at: "data get entity @s <minecraft:nbt_path>"}});
    expect(shapes[1]).toEqual({verdict: {handled: false, reason: "execute"}, shape: {modifiers: ["on target"], command: "say", rejection: "executeTarget"}});
    expect(shapes[2]?.verdict).toEqual({handled: false, reason: "entityNbt"});
    expect(shapes[2]?.shape?.command).toBe("kill");
    expect(shapes[3]).toEqual({verdict: {handled: false, reason: "entityNbt"}, shape: {modifiers: [], command: "data get entity", at: "data get entity @a <minecraft:nbt_path>"}});
    expect(shapes[4]).toEqual({verdict: {handled: false, reason: "macro"}});
    expect(shapes[5]).toEqual({verdict: {handled: false, reason: "syntax"}});
    // Handled rows carry no shape, and the plain verdict never carries shape fields.
    expect(runtimeCommandBreakdown("say private", context)).toEqual({verdict: {handled: true, route: "host"}});
    expect(runtimeCommandCoverage("execute on target run say private", steps)).toEqual({handled: false, reason: "execute"});
  });
  it("flags owner issues that closed, moved stage or vanished, and malformed owner rows (#611)", () => {
    const open = new Map<number, OwnerIssue>(Object.values(runtimeReasons).flatMap(([, stage, owner]) =>
      typeof owner === "number" && owner ? [[owner, {state: "OPEN", milestone: `段階${stage} …`}]] : []));
    expect(ownerIssues().length).toBeGreaterThan(0);
    expect(ownerProblems(open)).toEqual([]);
    const [first, second, third] = ownerIssues();
    const changed = new Map(open);
    changed.set(first!, {state: "CLOSED", milestone: "段階2 静的処理の拡大"});
    changed.set(second!, {state: "OPEN", milestone: "段階3 …"});
    changed.delete(third!);
    const problems = ownerProblems(changed);
    expect(problems.some(p => p.endsWith(`#${first} is closed`))).toBe(true);
    expect(problems.some(p => p.includes(`#${second} is in 段階3`))).toBe(true);
    expect(problems.some(p => p.endsWith(`#${third} not found`))).toBe(true);
    expect(ownerProblems(new Map(), {a: ["x", 2, 0], b: ["x", 0, 5], c: ["", 0, 0], d: ["y", 1, "note"]})).toEqual([
      "a: stage 2 without an owner issue", "b: label is empty or duplicated", "b: #5 without a stage", "b: #5 not found",
      "c: label is empty or duplicated", "d: a non-work owner must have stage 0",
    ]);
    expect(Object.keys(runtimeReasons)).toContain("macro");
  });
  it("reads stages and issues from the 予定 column of feature-status.md and flags stale ones (#1175)", () => {
    const markdown = [
      "| 要素 | 現状 | 予定 | 詳しく |", "| --- | --- | --- | --- |",
      "| a | 一部対応 | 段階1 [#1]、[#2]、段階2 [#3] | [#9] |",
      "| b | 未対応 | 機能：横断 [#4] | — |",
      "| c | 未対応 | [#5] | — |",
      "| d | 対応済み | — | — |",
      "", "| 現状 | 意味 |", "| --- | --- |", "| x | [#6] |", "",
      "[#1]: u", "[#2]: u", "[#3]: u", "[#4]: u", "[#5]: u", "[#6]: u", "[#7]: u", "[#9]: u",
    ].join("\n");
    expect(featureStatusPlans(markdown)).toEqual([
      {row: "a", stage: "段階1", issue: 1}, {row: "a", stage: "段階1", issue: 2}, {row: "a", stage: "段階2", issue: 3},
      {row: "b", stage: "横断", issue: 4}, {row: "c", issue: 5},
    ]);
    const issues = new Map<number, OwnerIssue>([
      [1, {state: "OPEN", milestone: "段階1 …"}], [2, {state: "CLOSED", milestone: "段階1 …"}], [3, {state: "OPEN", milestone: "段階1 …"}],
      [4, {state: "OPEN", milestone: "横断: …"}],
    ]);
    expect(featureStatusProblems(issues, markdown)).toEqual([
      "feature-status: [#7] is defined but unused",
      "feature-status a: #2 is closed", "feature-status a: #3 is in 段階1 …, not 段階2",
      "feature-status c: #5 without a stage", "feature-status c: #5 not found",
    ]);
    expect(featureStatusLinkProblems("[#8] と [#7](x)")).toEqual(["feature-status: [#8] has no link definition"]);
  });
  it("keeps every [#n] in feature-status.md defined and used (#1175)", () => {
    const markdown = readFileSync(featureStatusPath, "utf8");
    expect(featureStatusLinkProblems(markdown)).toEqual([]);
    expect(featureStatusPlans(markdown).length).toBeGreaterThan(0);
  });
});
