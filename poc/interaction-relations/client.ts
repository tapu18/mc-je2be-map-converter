// #1064: Beta APIs 無効の BDS に接続クライアント2人を参加させ、実際のクリックで照合する。GameTest は使わない。CI では流さない。
// 実行方法は docs/findings/04-Script-API/1064-interaction-click-relations.md。
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readBedrockLevelDat } from "@je2be/core";
import { BedrockServer } from "../../packages/bridge/src/bedrock.ts";
import { paths } from "../../packages/bridge/src/paths.ts";
import { waitBedrockTicks } from "../../packages/bridge/src/poc-kit.ts";
import { buildConvertedWorld } from "../../packages/bridge/src/scenario/run.ts";
import { prepareClientServers, ProtocolClient } from "../protocol-client.ts";
import { bedrockConsole, observe, pad, players, scenario, stands, type Observations, type PlayerName } from "./world.ts";

class Client extends ProtocolClient {
  /** Runtime ID of the interaction, which the server sends when it comes into view. */
  #interaction: bigint | undefined;

  constructor(name: PlayerName) {
    super(name, players.indexOf(name), (packet, data) => {
      if (packet === "add_entity" && data.entity_type === "je2be:interaction") this.#interaction = data.runtime_id;
    });
  }

  click(button: "right" | "left"): void {
    if (this.#interaction === undefined) throw Error(`${this.name} has not seen the interaction`);
    this.queue("inventory_transaction", {transaction: {
      legacy: {legacy_request_id: 0}, transaction_type: "item_use_on_entity", actions: [],
      transaction_data: {
        entity_runtime_id: this.#interaction, action_type: button === "right" ? "interact" : "attack", hotbar_slot: 0, hand: "main_hand",
        held_item: {network_id: 0}, player_pos: this.position, click_pos: {x: pad[0], y: pad[1] + 0.8, z: pad[2]},
      },
    }});
  }
}

const servers = await prepareClientServers();
const clients = new Map<PlayerName, Client>();
let converted: Awaited<ReturnType<typeof buildConvertedWorld>> | undefined, bds: BedrockServer | undefined;
try {
  converted = await buildConvertedWorld(scenario, []);

  const server = bds = await BedrockServer.start({world: converted.world, worldSettings: "preserve", betaApis: false});
  await server.waitForLog(line => line.includes("[je2be] initialized"), 30_000, "init");
  const port = servers.port();

  const move = async (name: PlayerName, id: string) => {
    const to = stands[name].map((v, i) => i === 1 && id === "nether" ? 100 : v).join(" ");
    const response = await server.exec(`execute in ${id} run tp ${name} ${to}`);
    assert.equal(response.result?.successCount, 1, `${name} did not move: ${JSON.stringify(response)}`);
    await delay(3000);
    const there = await server.exec(`execute in ${id} positioned ${to} run testfor @a[name=${name},r=8]`);
    assert.equal(there.result?.successCount, 1, `${name} is not in ${id}`);
  };
  const join_ = async (name: PlayerName) => {
    const client = new Client(name);
    clients.set(name, client);
    await client.join(port);
    await server.exec(`gamemode survival ${name}`);
    await move(name, "overworld");
  };
  for (const name of players) await join_(name);
  const results: Observations = await observe({
    ...bedrockConsole(server),
    click: async (name, button) => { clients.get(name)!.click(button); await delay(500); await waitBedrockTicks(server, 5); },
    dimension: move,
    leave: async name => { clients.get(name)!.leave(); clients.delete(name); await server.waitForLog(line => line.includes("Player disconnected") && line.includes(name), 30_000, "disconnect"); await waitBedrockTicks(server, 5); },
    join: join_,
  });
  console.log(JSON.stringify(results, null, 2));
  assert.deepEqual(server.log.filter(line => line.includes("UNSUPPORTED") || line.includes("Experiment(s) active")), []);
  const experiments = readBedrockLevelDat(readFileSync(join(paths.bedrockServer, "worlds", "je2be-test", "level.dat"))).root.tag.value.get("experiments");
  assert.equal((experiments?.type === "compound" ? experiments.value.get("gametest")?.value : undefined) ?? 0, 0);
  writeFileSync(new URL("./results.client.json", import.meta.url), JSON.stringify(results, null, 2) + "\n");
  assert.deepEqual(results, JSON.parse(readFileSync(new URL("./results.java.json", import.meta.url), "utf8")));
  console.log("matches Java");
} catch (error) {
  console.error(bds?.log.slice(-40).join("\n"));
  throw error;
} finally {
  for (const client of clients.values()) client.leave();
  await bds?.stop();
  if (converted) rmSync(converted.work, {recursive: true, force: true});
  servers.dispose();
}
