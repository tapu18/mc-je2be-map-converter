import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths } from "@je2be/bridge";
import { CommandParser, serializeCommandIR, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { writeInitPack } from "../../converter/src/convert.ts";

// #679: a function line the core does not support fails like a Java command; load, tick and schedule keep running.
it("keeps running load, tick and scheduled functions past unsupported lines, warning once per line", async () => {
  const dir = mkdtempSync(join(paths.servers, "runtime-unsupported-"));
  try {
    const tree = JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode;
    const parser = new CommandParser(tree, {textFormat: "snbt"});
    const entityNbt = "data get entity @s foo";
    const scripts = {
      "test:load": [entityNbt, "scoreboard players set #loaded clock 1", "schedule function test:later 1t"],
      "test:tick": [
        "scoreboard players add #before clock 1",
        "execute on attacker run scoreboard players add #attacker clock 1",
        "item modify entity @s weapon.mainhand test:modifier",
        "scoreboard players set #stored clock 5",
        `execute store success score #stored clock run ${entityNbt}`,
        "scoreboard players add #after clock 1",
      ],
      "test:later": [entityNbt, "scoreboard players add #later clock 1", "schedule function test:later 1t"],
    };
    const functions = Object.fromEntries(Object.entries(scripts).map(([id, lines]) => [id, lines.map(source => {
      const parsed = parser.parse(source);
      if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
      return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(source, parsed.nodes)});
    })]));
    const datapacks = {schemaVersion: 1, packs: [{functions, tags: {
      "minecraft:load": {values: ["test:load"]},
      "minecraft:tick": {values: ["test:tick"]},
    }}]};
    writeInitPack(dir, [{objective: "clock", scores: [{participant: "#after", score: 0}]}], [], JSON.stringify(datapacks));

    const bds = await BedrockServer.start({behaviorPacks: [join(dir, "behavior_packs", "je2be_init")], tickingArea: false});
    try {
      const scores = async () => {
        const {result} = await bds.request<{objective: string; scores: {participant: string; score: number}[]}[]>("scores");
        return Object.fromEntries(result?.find(row => row.objective === "clock")?.scores.map(
          ({participant, score}) => [participant, score],
        ) ?? []);
      };
      await expect.poll(async () => (await scores())["#after"] ?? 0, {timeout: 30_000}).toBeGreaterThanOrEqual(3);
      const first = await scores();
      expect(first).toMatchObject({"#loaded": 1, "#stored": 0});
      expect(first["#before"]).toBe(first["#after"]);
      expect(first["#later"]).toBeGreaterThanOrEqual(1);
      expect(first["#attacker"]).toBeUndefined();
      await expect.poll(async () => (await scores())["#after"] ?? 0, {timeout: 30_000}).toBeGreaterThan(first["#after"]!);
      await expect.poll(async () => (await scores())["#later"] ?? 0, {timeout: 30_000}).toBeGreaterThan(first["#later"]!);

      const warnings = bds.log.filter(line => line.includes("fails as unsupported"));
      for (const at of ["test:load command 1 ", "test:tick command 2 ", "test:tick command 3 ", "test:tick command 5 ", "test:later command 1 "]) {
        expect(warnings.filter(line => line.includes(`function ${at}`)), at).toHaveLength(1);
      }
      expect(warnings).toHaveLength(5);
      expect(bds.log.some(line => line.includes("tick stopped") || line.includes("initialization failed"))).toBe(false);
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
