import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AdmZip from "adm-zip";
import { executeCommand, MappingLookup, RuntimeState, type CommandIR, type ExecutionHost } from "@je2be/core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { BlockTags, readBlockTags } from "./block-tags.ts";
import { readRegistryTag } from "./entity-type-tags.ts";
import type { JavaGrammarInstallation } from "./java-grammars.ts";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "je2be-block-tags-")); });
afterEach(() => { rmSync(dir, {recursive: true, force: true}); });

const mappings = new MappingLookup({
  schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, items: [],
  blocks: [["stone", "stone"], ["dirt", "dirt"], ["kelp", "kelp"], ["kelp_plant", "kelp"]].map(([java, bedrock]) =>
    ({java: {id: `minecraft:${java}`, states: {}}, bedrock: {id: `minecraft:${bedrock}`, states: {}}})),
});
const condition = (id: string): CommandIR => ({source: `execute if block ~ ~ ~ #${id}`, context: [{kind: "if", nodes: [
  {kind: "literal", name: "block", start: 0, end: 0}, {kind: "argument", name: "pos", start: 0, end: 0},
  {kind: "argument", name: "block", start: 0, end: 0, value: {kind: "block", id, states: {}, tag: true}},
]}]} as unknown as CommandIR);

/** `condition` with a position that the runtime can evaluate. */
function atOrigin(id: string): CommandIR {
  const ir = condition(id), zero = {kind: "absolute", value: 0} as const;
  ir.context[0]!.nodes[1]!.value = {kind: "coordinates", coordinates: [zero, zero, zero]};
  return ir;
}

function load(version: string, dataVersion: number, chain = "chain", grass = "short_grass") {
  const current = dataVersion >= 3953, directory = current ? "block" : "blocks";
  const reports = join(dir, "reports");
  mkdirSync(reports);
  const grammar: JavaGrammarInstallation = {
    version, dataVersion, packFormat: 41, packMinor: 0, textFormat: "json", java: "",
    commandsPath: join(reports, "commands.json"), commandsSha256: "", serverDirectory: dir,
    source: {version, functionDirectory: current ? "function" : "functions", url: "", sha1: ""},
  };
  writeFileSync(join(reports, "registries.json"), JSON.stringify({"minecraft:block": {entries: Object.fromEntries(
    ["stone", "dirt", "kelp", "kelp_plant", chain, grass].map(id => [`minecraft:${id}`, {}]))}}));
  const vanilla = new AdmZip();
  vanilla.addFile(`data/minecraft/tags/${directory}/ground.json`, Buffer.from('{"values":["dirt"]}'));
  const bundle = new AdmZip();
  bundle.addFile(`META-INF/versions/${version}/server-${version}.jar`, vanilla.toBuffer());
  bundle.writeZip(join(dir, "server.jar"));
  const tag = (json: string) => readRegistryTag(Buffer.from(json), "test:tag");
  const packs = [
    {blockTags: {"minecraft:ground": tag('{"values":["stone"]}'), "t:nested": tag('{"values":["#ground",{"id":"#t:none","required":false}]}'),
      "t:broken": tag('{"values":["stone","minecraft:grass"]}'), "t:sea": tag('{"values":["kelp_plant","chain"]}'), "t:replaced": tag('{"values":["stone"]}')}},
    {blockTags: {"t:replaced": tag('{"replace":true,"values":["dirt"]}')}},
  ];
  return new BlockTags(() => readBlockTags({
    world: dir, dataVersion, datapacks: [], enabled: [], disabled: [], packOrder: [{builtin: "vanilla"}, {datapack: 0}, {datapack: 1}],
  }, grammar, packs), mappings);
}

it("merges vanilla and pack tags and reports undefined and ambiguous ones", () => {
  const tags = load("1.21.4", 4189);
  expect(tags.members("minecraft:ground")).toEqual(["minecraft:dirt", "minecraft:stone"]);
  expect(tags.members("t:nested")).toEqual(["minecraft:dirt", "minecraft:stone"]);
  expect(tags.members("t:replaced")).toEqual(["minecraft:dirt"]);
  expect(tags.rejection(condition("t:nested"))).toBeUndefined();
  expect(tags.warnings(condition("t:nested"))).toEqual([]);
  expect(tags.rejection(condition("t:broken"))).toMatch(/^unsupported block tag: #t:broken \(.*minecraft:grass\)$/);
  expect(tags.rejection(condition("t:none"))).toMatch(/^unsupported block tag: #t:none /);
  expect(tags.warnings(condition("t:sea"))).toEqual([expect.stringMatching(/^ambiguous block tag: #t:sea \(.*minecraft:kelp \/ .*minecraft:iron_chain\)$/)]);
});

it("gives an undefined tag no blocks before Java 1.21.2, as Java does", () => {
  const tags = load("1.20.6", 3839);
  expect(tags.members("t:nested")).toEqual(["minecraft:dirt", "minecraft:stone"]);
  for (const id of ["t:broken", "t:none"]) {
    expect(tags.members(id)).toEqual([]);
    expect(tags.rejection(condition(id))).toBeUndefined();
    expect(tags.warnings(condition(id))).toEqual([]);
  }
});

it("matches an iron_chain block with a tag that names chain before Java 1.21.9 (#1401)", () => {
  const matches = (tags: BlockTags, id: string) => {
    const state = new RuntimeState();
    state.blockTags.set("t:sea", tags.members("t:sea") ?? []);
    state.host = {readBlock: () => ({id, states: {axis: "y", waterlogged: "false"}})} as unknown as ExecutionHost;
    return executeCommand(state, atOrigin("t:sea")).success;
  };
  const old = load("1.21.8", 4440);
  expect(old.members("t:sea")).toEqual(["minecraft:kelp_plant", "minecraft:iron_chain"]);
  expect(matches(old, "minecraft:iron_chain")).toBe(true);
  expect(matches(old, "minecraft:stone")).toBe(false);
});

it("drops a tag that names chain since Java 1.21.9, as Java does", () => {
  const tags = load("1.21.9", 4554, "iron_chain");
  expect(tags.members("t:sea")).toBeUndefined();
  expect(tags.rejection(condition("t:sea"))).toMatch(/^unsupported block tag: #t:sea \(.*minecraft:chain\)$/);
});

it("names the states that Bedrock loses in a tag condition (#1421)", () => {
  const leaves = new MappingLookup({
    schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, items: [],
    blocks: ["1", "2"].map(distance => ({java: {id: "minecraft:oak_leaves", states: {distance}}, bedrock: {id: "minecraft:oak_leaves", states: {}}})),
  });
  const tags = new BlockTags(() => ({tags: new Map([["t:leaves", ["minecraft:oak_leaves"]]]), missing: new Map(), absentIsEmpty: false}), leaves);
  const ir = condition("t:leaves");
  expect(tags.warnings(ir)).toEqual([]);
  Object.assign(ir.context[0]!.nodes[2]!.value!, {states: {distance: "1"}});
  expect(tags.warnings(ir)).toEqual(["ambiguous block tag: #t:leaves (状態の違いが残らない BE のブロック: minecraft:oak_leaves（distance）)"]);
});

it("reads grass in a tag as short_grass before Java 1.20.3, and drops the tag from then on (#1680)", () => {
  expect(load("1.20.2", 3578, "chain", "grass").members("t:broken")).toEqual(["minecraft:stone", "minecraft:short_grass"]);
  rmSync(join(dir, "reports"), {recursive: true});
  expect(load("1.20.3", 3698).members("t:broken")).toEqual([]);
});
