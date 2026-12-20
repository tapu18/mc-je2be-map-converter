// #1137: Beta APIs 無効の BDS に接続クライアント2人を参加させ、シナリオ datapack/spectate を Java の記録と照合し、
// クライアントに届くカメラの指示を記録する。GameTest は使わない。CI では流さない。
// 実行方法は docs/findings/05-コマンドの意味の違い/1137-spectate.md。
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { JoinPlayers } from "../../packages/bridge/src/scenario/load-tick.ts";
import { prepareClientServers, ProtocolClient } from "../protocol-client.ts";

type Vector = {x: number; y: number; z: number};
type Camera = {position?: Vector; rotation?: {x?: number; z?: number; y?: number}; clear?: true};

const servers = await prepareClientServers();
try {
  // These read the server paths when they load.
  const { assessComparison, unexpectedDiffs } = await import("../../packages/bridge/src/scenario/compare.ts");
  const { loadScenarios, readGolden } = await import("../../packages/bridge/src/scenario/load.ts");
  const { runBedrockRuntimeActions } = await import("../../packages/bridge/src/scenario/load-tick.ts");
  const scenario = loadScenarios().find(({id}) => id === "datapack/spectate")!;
  const cameras: Camera[] = [];
  const join: JoinPlayers = async (bds, names) => {
    const clients: ProtocolClient[] = [];
    try {
      for (const [index, name] of names.entries()) {
        const client = new ProtocolClient(name, index, (packet, data) => {
          if (packet !== "camera_instruction" || name !== "Probe") return;
          const {position, rotation} = data.instruction_set ?? {};
          if (data.instruction_set) cameras.push({position, rotation});
          if (data.clear) cameras.push({clear: true});
        });
        clients.push(client);
        await client.join(servers.port());
        const moved = await bds.exec(`tp ${name} 8.5 -59 8.5`);
        assert.equal(moved.result?.successCount, 1, `${name} did not move: ${JSON.stringify(moved)}`);
      }
      await delay(2000);
    } catch (error) {
      for (const client of clients) client.leave();
      throw error;
    }
    return () => { for (const client of clients) client.leave(); };
  };
  const {java} = JSON.parse(readFileSync(new URL("../../tools/servers.json", import.meta.url), "utf8")) as {java: {version: string}};
  const {state, log} = await runBedrockRuntimeActions(scenario, java.version, join);
  const result = assessComparison(readGolden(scenario)!.state, state, scenario.requiredObservations, scenario.knownDiffs);
  // Until a client has answered a teleport, its input still turns the player to the rotation before it (varies by run).
  const [late, other] = [true, false].map(yaw => unexpectedDiffs(result, scenario.knownDiffs).filter(({path}) => path.endsWith("_yaw") === yaw));
  assert.deepEqual(other, []);
  console.log("rotations the client had not answered yet:", late);
  assert.deepEqual(log.filter(line => /Experiment\(s\) active:.*\bgtst\b|spectate failed|tick stopped/.test(line)), []);
  writeFileSync(new URL("./results.client.json", import.meta.url), JSON.stringify({cameras}, null, 1) + "\n");
  console.log(`${cameras.length} camera instructions, ${cameras.filter(({clear}) => clear).length} of them clear`);
} finally { servers.dispose(); }
