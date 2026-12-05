import { describe, expect, it } from "vitest";
import { CommandParser, MappingLookup, type CommandTreeNode, type RewriteContext } from "@je2be/core";
import { runtimeCommandCoverage, runtimeDefinitionCoverage } from "./runtime-coverage.ts";
const arg = (parser: string, children?: CommandTreeNode["children"]): CommandTreeNode => ({type: "argument", parser, ...(children ? {children} : {executable: true})});
const lit = (children: NonNullable<CommandTreeNode["children"]>): CommandTreeNode => ({type: "literal", children});
const context: RewriteContext = {
  parser: new CommandParser({type: "root", children: {
    function: lit({name: arg("minecraft:function")}),
    say: lit({message: arg("minecraft:message")}),
    kill: lit({targets: arg("minecraft:entity")}),
    data: lit({get: lit({entity: lit({target: arg("minecraft:entity", {path: arg("minecraft:nbt_path")})})})}),
    execute: lit({as: lit({targets: arg("minecraft:entity", {run: {type: "literal", redirect: ["function"]}})})}),
  }}, {textFormat: "snbt", version: "26.3"}),
  mappings: new MappingLookup({schemaVersion: 1, source: {repository: "fixture", revision: "fixture", javaVersion: "test", bedrockVersion: "test", sha256: {}}, blocks: [], items: []}),
  blockDefaults: () => undefined,
};
describe("runtime corpus coverage", () => {
  it("distinguishes runtime functions from terminal native delegates without resolving private references", () => {
    expect(runtimeCommandCoverage("function private:secret", context)).toEqual({handled: true, route: "core"});
    expect(runtimeCommandCoverage("say private message", context)).toEqual({handled: true, route: "host"});
    expect(runtimeCommandCoverage("kill @e[dx=1]", context)).toEqual({handled: true, route: "host"});
  });
  it("detects unsupported argument NBT even when the grammar accepts the command", () => {
    expect(runtimeCommandCoverage("kill @e[nbt={PrivateSecret:1b}]", context)).toEqual({handled: false, reason: "entityNbt"});
    expect(runtimeCommandCoverage("data get entity @s PrivateSecret", context)).toEqual({handled: false, reason: "entityNbt"});
    expect(runtimeCommandCoverage("data get entity @e[dx=1,limit=1] Pos", context)).toEqual({handled: true, route: "core"});
    expect(runtimeCommandCoverage("data get entity @e[dx=1,x_rotation=0..90] Pos", context)).toEqual({handled: false, reason: "selectorOther"});
    expect(runtimeCommandCoverage("data get entity @e[x_rotation=0..90] Pos", context)).toEqual({handled: false, reason: "selectorOther"});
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
    expect(runtimeDefinitionCoverage("advancement", {criteria: {manual: {trigger: "minecraft:impossible"}}}, context)).toEqual([]);
    expect(runtimeDefinitionCoverage("advancement", null, context)).toEqual(["definitionInvalid"]);
  });
});
