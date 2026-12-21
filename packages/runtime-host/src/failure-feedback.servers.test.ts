import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths } from "@je2be/bridge";
import {
  buildMcstructure, commandBlock, CommandParser, lineJumps, serializeCommandIR, toCommandIR, type CommandTreeNode,
} from "@je2be/core";
import { waitBedrockTicks } from "../../bridge/src/poc-kit.ts";
import { writeInitPack } from "../../converter/src/init-pack-writer.ts";

const players = ["Operator", "Visitor"];

/**
 * Spawns one operator and one visitor, and logs every chat packet BDS sends. `packetSend` has no contents, and names the
 * first simulated player as the recipient of every simulated player's packets, so the test counts packets: one for each
 * player. The same packets reached a real client: docs/findings/04-Script-API/905-failure-feedback.md.
 */
function writeChatProbe(root: string): { pack: string; script: string } {
  const pack = join(root, "chat-probe"), script = randomUUID();
  mkdirSync(join(pack, "scripts"), {recursive: true});
  writeFileSync(join(pack, "manifest.json"), JSON.stringify({
    format_version: 2, header: {name: "je2be chat probe", description: "", uuid: randomUUID(), version: [0, 1, 0], min_engine_version: [1, 21, 0]},
    modules: [{type: "script", language: "javascript", entry: "scripts/main.js", uuid: script, version: [0, 1, 0]}],
    dependencies: [
      ...(JSON.parse(readFileSync(join(paths.bridgePack, "manifest.json"), "utf8")) as {dependencies: unknown[]}).dependencies,
      {module_name: "@minecraft/server-gametest", version: "1.0.0-beta"}, {module_name: "@minecraft/server-net", version: "1.0.0-beta"},
    ],
  }));
  writeFileSync(join(pack, "scripts", "main.js"), `
import { CustomCommandStatus, GameMode, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import { beforeEvents, PacketId } from "@minecraft/server-net";
beforeEvents.packetSend.subscribe(event => console.warn("CHAT_PACKET " + event.recipients.length),
  {monitoredPacketIds: [PacketId.TextPacket]});
// A success with a message is what BDS does announce to operators.
system.beforeEvents.startup.subscribe(({customCommandRegistry}) => customCommandRegistry.registerCommand(
  {name: "probe:announce", description: "probe", permissionLevel: 0}, () => ({status: CustomCommandStatus.Success, message: "announced"})));
world.afterEvents.worldLoad.subscribe(() => system.run(() => {
  for (const [i, name] of ${JSON.stringify(players)}.entries()) {
    const player = spawnSimulatedPlayer({x: 8.5, y: -59, z: 8.5 + i, dimension: world.getDimension("overworld")}, name, GameMode.Survival);
    player.commandPermissionLevel = i === 0 ? 2 : 0;
  }
  console.warn("CHAT_PROBE_READY");
}));
`);
  return {pack, script};
}

// #905: Java shows nothing to players when a function line or a command block fails. The log names the file line.
it("keeps failed lines out of the chat and names them in the content log", async () => {
  const dir = mkdtempSync(join(paths.servers, "failure-feedback-"));
  const probe = writeChatProbe(dir);
  // BDS allows server-net only to script modules it is configured for.
  const permissions = join(paths.bedrockServer, "config", probe.script);
  try {
    const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
    const scripts: Record<string, [number, string][]> = {
      "test:fails": [
        [2, "scoreboard players add #start clock 1"],
        [3, "item modify entity @s weapon.mainhand test:modifier"],
        [5, "particle minecraft:flame ~ ~ ~"],
        [6, "say rejected"],
        [9, "kill @e[tag=nobody]"],
        [10, "function test:missing"],
        [11, "scoreboard players add #end clock 1"],
        [12, "return fail"],
      ],
      "test:quiet": [[1, "scoreboard players add #quiet clock 1"]],
      "test:tick": [[1, "function test:fails"], [2, "kill @e[tag=nobody]"]],
    };
    const functions = Object.fromEntries(Object.entries(scripts).map(([id, lines]) => [id, lines.map(([, source]) => {
      const parsed = parser.parse(source);
      if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
      return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(source, parsed.nodes)});
    })]));
    const functionLines = {"test:fails": lineJumps(scripts["test:fails"]!.map(([line]) => line))!};
    writeInitPack(dir, {objectives: [{objective: "clock", scores: [{participant: "#end", score: 0}]}], datapacks: {
      schemaVersion: 1, packs: [{functions, functionLines, tags: {"minecraft:tick": {values: ["test:tick"]}}}],
    }, nativeCommands: [["say rejected", "nosuchcommand"]]});
    const init = join(dir, "behavior_packs", "je2be_init");
    const structures = join(init, "structures", "je2be");
    mkdirSync(structures, {recursive: true});
    const launch = (id: string) => `je2be:run ${id} ~ ~ ~ ^ ^ ^1 overworld`;
    const blocks = {
      announce: "probe:announce", function: launch("test:fails"), missing: launch("test:absent"), quiet: launch("test:quiet"),
      as_players: `execute as @a run ${launch("test:fails").replace("overworld", "overworld @s")}`,
      native: "setblock 0 -70 0 stone", syntax: "nosuchcommand",
    };
    for (const [name, command] of Object.entries(blocks)) {
      writeFileSync(join(structures, `${name}.mcstructure`), buildMcstructure({size: [1, 1, 1], blocks: [
        commandBlock({pos: [0, 0, 0], kind: "impulse", command, facing: 1, alwaysActive: true}),
      ]}));
    }
    mkdirSync(permissions, {recursive: true});
    writeFileSync(join(permissions, "permissions.json"), JSON.stringify({allowed_modules: [
      "@minecraft/server", "@minecraft/server-gametest", "@minecraft/server-net",
    ]}));

    const bds = await BedrockServer.start({behaviorPacks: [init, probe.pack], betaApis: true});
    try {
      await bds.waitForLog(line => line.includes("CHAT_PROBE_READY"), 30_000, "chat probe");
      const clock = async () => {
        const {result} = await bds.request<{objective: string; scores: {participant: string; score: number}[]}[]>("scores");
        const scores = Object.fromEntries(result?.find(row => row.objective === "clock")?.scores.map(row => [row.participant, row.score]) ?? []);
        return {start: scores["#start"] ?? 0, end: scores["#end"] ?? 0};
      };
      await expect.poll(async () => (await clock()).end, {timeout: 30_000}).toBeGreaterThan(0);
      for (const rule of ["commandblockoutput", "sendcommandfeedback"]) expect((await bds.exec(`gamerule ${rule} true`)).ok).toBe(true);
      await waitBedrockTicks(bds, 10);

      const chatDuring = async (act: () => Promise<void>) => {
        const start = bds.log.length;
        await act();
        await waitBedrockTicks(bds, 10);
        return bds.log.slice(start).filter(line => line.includes("CHAT_PACKET ")).length;
      };
      const place = (name: string) => async () => {
        expect((await bds.exec("setblock 4 -50 4 air")).ok).toBe(true);
        expect((await bds.exec(`structure load je2be:${name} 4 -50 4`)).result?.successCount, name).toBe(1);
      };
      // The probe does see what BDS announces: only to the operator, and to everyone from tellraw.
      expect(await chatDuring(place("announce"))).toBe(1);
      expect(await chatDuring(async () => { await bds.exec('tellraw @a {"rawtext":[{"text":"hello"}]}'); })).toBe(players.length);

      // The tick function fails on every tick, and no failing command block adds anything.
      for (const name of Object.keys(blocks).filter(name => name !== "announce")) {
        const before = (await clock()).start;
        expect(await chatDuring(place(name)), name).toBe(0);
        expect((await clock()).start, name).toBeGreaterThan(before);
      }

      const reports = () => bds.log.filter(line => /\[je2be\] [A-Z_]+ (?:function|command)/.test(line)).map(line => line.slice(line.indexOf("[je2be] ")));
      const conversion = [
        expect.stringMatching(/^\[je2be\] UNSUPPORTED function test:fails line 3: item modify .* \(unsupported: item modify/),
        expect.stringMatching(/^\[je2be\] NO_BE_COMMAND function test:fails line 5: particle minecraft:flame ~ ~ ~/),
        expect.stringMatching(/^\[je2be\] NATIVE_SYNTAX function test:fails line 6: say rejected \(.*Syntax error: /),
      ];
      expect(reports()).toEqual(conversion);

      const detailed = [
        ...conversion,
        "[je2be] NATIVE_FAILED function test:fails line 9: kill @e[tag=nobody] (native command failed)",
        "[je2be] UNKNOWN_FUNCTION function test:fails line 10: function test:missing (unknown function)",
        "[je2be] NATIVE_FAILED function test:tick line 2: kill @e[tag=nobody] (native command failed)",
      ];
      let start = reports().length;
      expect(await chatDuring(async () => { expect((await bds.exec("je2be:diagnostics on")).result?.successCount).toBe(1); })).toBe(0);
      expect(reports().slice(start)).toEqual(detailed);
      start = reports().length;
      // A function that ends without `return` gives its launcher no result, which is not a failure.
      expect(await chatDuring(place("quiet"))).toBe(0);
      expect(await chatDuring(place("missing"))).toBe(0);
      expect(reports().slice(start)).toEqual(["[je2be] UNKNOWN_FUNCTION command: je2be:run test:absent (unknown function)"]);

      // The mode survives a restart, so it covers the first functions of the world.
      const restarted = await bds.restart();
      try {
        const lines = () => restarted.log.filter(line => /\[je2be\] [A-Z_]+ function/.test(line)).map(line => line.slice(line.indexOf("[je2be] ")));
        await expect.poll(lines, {timeout: 30_000}).toEqual(detailed);
        expect((await restarted.exec("je2be:diagnostics off")).result?.successCount).toBe(1);
      } finally { await restarted.stop(); }
    } catch (error) {
      await bds.stop().catch(() => undefined);
      throw error;
    }
  } finally {
    rmSync(permissions, {recursive: true, force: true});
    rmSync(dir, {recursive: true, force: true});
  }
}, 180_000);
