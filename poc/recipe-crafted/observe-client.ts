// クラフトのときに BDS の安定版 API に届く通知を、接続クライアントの操作ごとに記録する（#1633）。CI では流さない。
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { prepareClientServers } from "../protocol-client.ts";
import { CraftClient, cursor, gridStart, table } from "./craft-client.ts";

const script = `
import { ItemStack, system, world } from "@minecraft/server";
const show = s => s ? s.typeId.replace("minecraft:", "") + "*" + s.amount : "-";
let trace = [], since = 0;
const log = (...entry) => trace.push([system.currentTick - since, ...entry]);
for (const name of ["playerInteractWithBlock", "blockContainerOpened", "blockContainerClosed", "entityContainerOpened", "entityContainerClosed"])
  world.afterEvents[name].subscribe(e => log(name, e.block?.typeId));
world.afterEvents.playerInventoryItemChange.subscribe(e => log("slot", e.slot, show(e.beforeItemStack), show(e.itemStack)));
world.afterEvents.entityItemPickup.subscribe(e => log("pickup", e.entity.typeId, e.items.map(show).join()));
world.afterEvents.entityItemDrop.subscribe(e => log("drop", e.entity.typeId, e.items.map(i => show(i.getComponent?.("minecraft:item")?.itemStack ?? i)).join()));
let held = "-";
system.runInterval(() => {
  const now = show(world.getAllPlayers()[0]?.getComponent("minecraft:cursor_inventory")?.item);
  if (now !== held) log("cursor", held, now);
  held = now;
}, 1);
system.afterEvents.scriptEventReceive.subscribe(({id, message}) => {
  if (id === "probe:start") {
    const inventory = world.getAllPlayers()[0].getComponent("minecraft:inventory").container;
    inventory.clearAll();
    JSON.parse(message).items.forEach(([item, count], slot) => inventory.setItem(slot, new ItemStack("minecraft:" + item, count)));
    system.runTimeout(() => { trace = []; since = system.currentTick; }, 2);
  }
  if (id === "probe:end") console.log("CRAFT_TRACE " + JSON.stringify({name: message, trace}));
});
`;
const servers = await prepareClientServers();
const pack = mkdtempSync(join(tmpdir(), "je2be-craft-pack-"));
const { BedrockServer } = await import("../../packages/bridge/src/bedrock.ts");
const { jsonLines } = await import("../../packages/bridge/src/poc-kit.ts");
const client = new CraftClient("CraftProbe");
let bds: InstanceType<typeof BedrockServer> | undefined;
try {
  mkdirSync(join(pack, "scripts"));
  writeFileSync(join(pack, "scripts/main.js"), script);
  writeFileSync(join(pack, "manifest.json"), JSON.stringify({format_version: 2,
    header: {name: "Craft probe", description: "", uuid: randomUUID(), version: [0, 1, 0], min_engine_version: [1, 26, 70]},
    modules: [{type: "script", language: "javascript", uuid: randomUUID(), version: [0, 1, 0], entry: "scripts/main.js"}],
    dependencies: [{module_name: "@minecraft/server", version: "2.11.0"}]}));
  const server = bds = await BedrockServer.start({behaviorPacks: [pack], betaApis: false});
  await client.join(servers.port());
  await server.exec("gamemode survival CraftProbe");
  await server.exec("fill 6 -61 6 10 -61 12 stone");
  await server.exec("tp CraftProbe 8.5 -60 8.5");
  await delay(1000);
  await server.exec(`setblock ${table.x} ${table.y} ${table.z} crafting_table`);
  await delay(1000);
  const T = gridStart.table, H = gridStart.hand, g = (n: number) => client.grid(n);
  const trial = async (name: string, items: [string, number][], run: () => Promise<unknown[]>) => {
    server.console(`scriptevent probe:start ${JSON.stringify({items})}`);
    await delay(500);
    let status: unknown;
    try { status = await run(); } catch (error) { status = String(error); }
    await delay(300);
    server.console(`scriptevent probe:end ${name}`);
    await delay(200);
    if (server.log.some(line => / ERROR\]/.test(line))) console.log(server.log.filter(line => / ERROR\]/.test(line)).slice(-3).join("\n"));
    console.log(name, JSON.stringify(status), "\n   " + jsonLines<{name: string; trace: unknown[][]}>(server.log, "CRAFT_TRACE").at(-1)?.trace.map(t => t.join(" ")).join("\n   "));
  };
  const sticks: [string, number][] = [["oak_planks", 4]];
  const lay = async (start: number, width: number, count: number) => [await client.move(0, g(start), count), await client.move(0, g(start + width), count)];
  await trial("table to cursor", sticks, async () => { await client.open("table"); const s = [...await lay(T, 3, 1), await client.craft("minecraft:stick", [T, T + 3], cursor, {result: 4}), await client.move(cursor, 5, 4)]; await client.close(); return s; });
  await trial("table shift click twice", sticks, async () => { await client.open("table"); const s = [...await lay(T, 3, 2), await client.craft("minecraft:stick", [T, T + 3], 5, {times: 2, result: 4})]; await client.close(); return s; });
  await trial("hand to cursor", sticks, async () => { await client.open("hand"); const s = [...await lay(H, 2, 1), await client.craft("minecraft:stick", [H, H + 2], cursor, {result: 4}), await client.move(cursor, 5, 4)]; await client.close(); return s; });
  await trial("hand shift click", sticks, async () => { await client.open("hand"); const s = [...await lay(H, 2, 1), await client.craft("minecraft:stick", [H, H + 2], 5, {result: 4})]; await client.close(); return s; });
  await trial("recipe book", sticks, async () => { await client.open("table"); const s = [await client.auto("minecraft:stick", ["minecraft:oak_planks", "minecraft:oak_planks"], [[0, 1], [0, 1]], 5, 4)]; await client.close(); return s; });
  await trial("lay and close", sticks, async () => { await client.open("table"); const s = await lay(T, 3, 1); await client.close(); return s; });
  await trial("lay, close and craft by hand", sticks, async () => { await client.open("table"); await lay(T, 3, 1); await client.close(); await client.open("hand"); const s = [...await lay(H, 2, 1), await client.craft("minecraft:stick", [H, H + 2], cursor, {result: 4})]; await client.close(); return s; });
  await trial("leave ingredients in the grid", sticks, async () => { await client.open("hand"); const s = [...await lay(H, 2, 2), await client.craft("minecraft:stick", [H, H + 2], 5, {result: 4})]; await client.close(); return s; });
  await trial("drop the result", sticks, async () => { await client.open("table"); const s = [...await lay(T, 3, 1), await client.craftAndDrop("minecraft:stick", [T, T + 3], 4)]; await client.close(); return s; });
  await trial("take from a chest", [], async () => { await server.exec(`setblock ${table.x} ${table.y} ${table.z} chest`); await server.exec(`replaceitem block ${table.x} ${table.y} ${table.z} slot.container 0 stick 4`); await delay(300); await client.open("table"); const s = [await client.takeFromContainer(0, 5, 4)]; await client.close(); return s; });
  await trial("pick up", sticks, async () => { await server.exec("execute as CraftProbe at @s run loot spawn ~ ~ ~ loot \"entities/skeleton\""); await delay(1500); return []; });
} catch (error) {
  console.error(bds?.log.slice(-30).join("\n"));
  throw error;
} finally {
  client.leave();
  await bds?.stop();
  servers.dispose();
  rmSync(pack, {recursive: true, force: true});
}
