import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths } from "@je2be/bridge";
import { writeInitPack } from "@je2be/converter";
import { createSimulatedPlayerPack, simulatedInput, spawnSimulatedPlayers } from "../../bridge/src/simulated-player.ts";
import { waitBedrockTicks } from "../../bridge/src/poc-kit.ts";

const player = "TriggerProbe";

// Java's matching results are recorded by scenarios/convert/trigger-input. This checks who may use the BE entry point.
it("accepts /je2be:trigger only from a player source (#724)", async () => {
  const dir = mkdtempSync(join(paths.servers, "trigger-input-"));
  const players = createSimulatedPlayerPack([player], true);
  try {
    writeInitPack(dir, {objectives: [
      {objective: "t", criterion: "trigger", enabled: [player], scores: [{participant: player, score: 0}]},
      {objective: "u", criterion: "trigger", enabled: [player], scores: [{participant: player, score: 0}]},
      {objective: "d", criterion: "dummy", scores: [{participant: player, score: 0}]},
    ], datapacks: {schemaVersion: 1, packs: []}});
    const bds = await BedrockServer.start({behaviorPacks: [join(dir, "behavior_packs/je2be_init"), players], betaApis: true});
    try {
      await spawnSimulatedPlayers(bds, [player], true);
      const scores = async () => {
        await waitBedrockTicks(bds, 2);
        const result = await bds.request<{objective: string; scores: {participant: string; score: number}[]}[]>("scores");
        if (!result.ok) throw Error(result.error);
        return Object.fromEntries((result.result ?? []).map(o => [o.objective, o.scores.find(s => s.participant === player)?.score]));
      };
      const console = async (command: string) => {
        const result = await bds.exec(command);
        if (!result.ok) throw Error(result.error);
        return result.result?.successCount;
      };
      const typed = (command: string) => simulatedInput(bds, {op: "command", name: player, command});
      // GameTest chat sends the text as a chat message; it does not run a typed command.
      await simulatedInput(bds, {op: "chat", name: player, message: "/je2be:trigger t set 3"});
      expect(await scores()).toEqual({t: 0, u: 0, d: 0});
      // The server console has no player: it cannot trigger for anyone.
      expect(await console("je2be:trigger t set 4")).toBe(0);
      expect(await scores()).toEqual({t: 0, u: 0, d: 0});
      // The player is the source. Entity.runCommand does not apply the player's permission level (a privileged
      // command still succeeds at level Any), so the registered level Any is checked with a real client (#421).
      await simulatedInput(bds, {op: "permission", name: player, level: 0});
      expect(await typed("scoreboard players set @s d 9")).toBe(1);
      expect(await typed("je2be:trigger t set 5")).toBe(1);
      expect(await typed("je2be:trigger t add 1")).toBe(0);
      expect(await scores()).toEqual({t: 5, u: 0, d: 9});
      // Like Java's `execute as <player> run trigger`, an executing player is the source.
      expect(await console(`execute as ${player} run je2be:trigger u`)).toBe(1);
      expect(await console(`execute as ${player} run je2be:trigger u`)).toBe(0);
      expect(await console(`execute as ${player} run je2be:trigger d set 2`)).toBe(0);
      expect(await scores()).toEqual({t: 5, u: 1, d: 9});
    } finally { await bds.stop(); }
  } finally {
    rmSync(dir, {recursive: true, force: true});
    rmSync(players, {recursive: true, force: true});
  }
}, 120_000);
