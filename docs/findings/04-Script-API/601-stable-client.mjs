// Run from the repository root. See 601-stable-script-api.md for prerequisites.
import assert from "node:assert/strict";
import { once } from "node:events";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BedrockServer } from "../../../packages/bridge/src/bedrock.ts";
import { paths } from "../../../packages/bridge/src/paths.ts";
import { freeUdpPort } from "../../../packages/bridge/src/resources.ts";
import { buildConvertedWorld } from "../../../packages/bridge/src/scenario/run.ts";

const require = createRequire(import.meta.url);
const { createVanillaClient } = require("bedrock-protocol/tools/vanillaClient.js");
const fixture = {
  description: "Stable Script API client probe",
  setup: ["scoreboard objectives add probe dummy"],
  actions: [],
  observe: {},
  datapack: {
    functions: {
      "stable:offer": ['tellraw @a {"text":"Pick","click_event":{"action":"run_command","command":"/trigger choice add 3"}}'],
      "stable:reward": ["scoreboard players add @s probe 1"],
      "stable:enable": ["scoreboard objectives add choice trigger", "scoreboard players enable @a choice"],
    },
    advancements: {
      "stable:loot": {
        criteria: { carrying: { trigger: "minecraft:inventory_changed", conditions: { items: [{ items: "minecraft:diamond", count: { min: 2 } }] } } },
        rewards: { function: "stable:reward" },
      },
    },
  },
};

const scratch = mkdtempSync(join(tmpdir(), "je2be-stable-client-"));
let converted, bds, client;
try {
  const bedrock = join(scratch, "bedrock");
  const java = join(scratch, "java");
  cpSync(paths.bedrockServer, bedrock, {
    recursive: true,
    filter: source => !["worlds", ".je2be.lock"].includes(basename(source)),
  });
  mkdirSync(java);
  for (const file of ["server.jar", "eula.txt"]) copyFileSync(join(paths.javaServer, file), join(java, file));
  symlinkSync(join(paths.servers, "tools"), join(scratch, "tools"));
  Object.assign(paths, { bedrockServer: bedrock, javaServer: java, servers: scratch });

  converted = await buildConvertedWorld(fixture, []);
  const properties = join(bedrock, "server.properties");
  const udpPort = await freeUdpPort("udp4");
  writeFileSync(properties, readFileSync(properties, "utf8")
    .replace(/^transport=.*$/m, "transport=nethernet")
    .replace(/^server-ip=.*$/m, "server-ip=127.0.0.1")
    .replace(/^server-udp-ports=.*$/m, `server-udp-ports=${udpPort}`));
  bds = await BedrockServer.start({ world: converted.world, worldSettings: "preserve" });
  await bds.waitForLog(line => line.includes("[je2be] initialized"), 10_000, "init");
  assert.equal(bds.log.some(line => line.includes("Experiment(s) active")), false);

  const port = Number(/^server-port=(\d+)$/m.exec(readFileSync(properties, "utf8"))[1]);
  client = createVanillaClient({
    host: "127.0.0.1", port, username: "StableProbe", offline: true,
    transport: "nethernet", version: "1.26.60", connectTimeout: 20_000,
  });
  client.on("error", error => console.error(error));
  const acceptPacks = () => client.write("resource_pack_client_response", {
    response_status: "completed", response_status_name: "resourcepackstackfinished", resourcepackids: [],
  });
  client.once("resource_packs_info", () => {
    client.once("resource_pack_stack", acceptPacks);
    acceptPacks();
    client.queue("client_cache_status", { enabled: false });
    client.queue("request_chunk_radius", { chunk_radius: 4 });
  });
  const spawn = once(client, "spawn", { signal: AbortSignal.timeout(30_000) });
  client.connect();
  await spawn;

  const run = name => bds.exec(`je2be:run "stable:${name}" 8 -60 8 8 -60 9 overworld`);
  assert.equal((await run("enable")).result?.successCount, 1);
  const request = once(client, "modal_form_request", { signal: AbortSignal.timeout(10_000) });
  await run("offer");
  const [{ form_id, data }] = await request;
  const form = JSON.parse(data);
  assert.equal(form.title, "選択してください");
  assert.equal(form.elements[0]?.text, "Pick");
  client.queue("modal_form_response", { form_id, has_response_data: true, data: "0", has_cancel_reason: false });
  assert.equal((await bds.exec("give StableProbe diamond 2")).result?.successCount, 1);

  const playerScore = (scores, objective) => scores?.find(row => row.objective === objective)
    ?.scores.find(row => row.participant === "StableProbe")?.score;
  const deadline = Date.now() + 5000;
  let observed;
  do {
    const { result } = await bds.request("scores");
    observed = { choice: playerScore(result, "choice"), probe: playerScore(result, "probe") };
    if (observed.choice === 3 && observed.probe === 1) break;
    await delay(100);
  } while (Date.now() < deadline);
  assert.deepEqual(observed, { choice: 3, probe: 1 });
  console.log(JSON.stringify({ form: form.title, button: form.elements[0].text, scores: observed }));
} catch (error) {
  console.error(bds?.log.slice(-40).join("\n"));
  throw error;
} finally {
  client?.close();
  await bds?.stop();
  if (converted) rmSync(converted.work, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
}
