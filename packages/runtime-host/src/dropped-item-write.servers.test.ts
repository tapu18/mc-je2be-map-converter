import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer } from "@je2be/bridge";
import { jsonLines } from "../../bridge/src/poc-kit.ts";

// What scenarios/datapack/dropped-item-write cannot see: names, lore, enchantments, fire, and the order after a restart (#1353).
const here = dirname(fileURLToPath(import.meta.url));
const probe = `
import { ItemStack, system, world } from "@minecraft/server";
import { nbt, parseSnbt, readNbtPath, RuntimeState, StringReader } from "@je2be/core";
import { ensureNbtPath, insertNbtPath } from "../../core/src/runtime/nbt-mutation.ts";
import { buildStack } from "./item-command.ts";
import { entityItems, itemLore, storedItemComponents } from "./item-nbt.ts";
import { currentEntity, orderId, trackReplaced } from "./replaced-entities.ts";
trackReplaced();
const ids = new Map(["stick", "clock", "iron_sword", "diamond_sword"].map(id => ["minecraft:" + id, "minecraft:" + id]));
const items = entityItems(ids, new RuntimeState().scores);
const dim = () => world.getDimension("overworld");
const path = text => readNbtPath(new StringReader(text));
const custom = 'Item.components."minecraft:', look = entity => {
  const stack = entity.getComponent("minecraft:item").itemStack;
  return {type: stack.typeId, name: stack.nameTag ?? null, lore: itemLore(stack), data: [...storedItemComponents(stack).value.keys()],
    enchantments: (stack.getComponent("minecraft:enchantable")?.getEnchantments() ?? []).map(e => [e.type.id, e.level])};
};
const spawn = (spec, x) => dim().spawnItem(buildStack({amount: 1, ...spec}, id => id), {x, y: -50, z: 4});
const append = (at, value) => ({edit: root => { ensureNbtPath(root, path(at), nbt.list("end", [])); return insertNbtPath(root, path(at), -1, [value], {mixed: true}); }});
const operations = {
  edit() {
    const id = spawn({id: "minecraft:iron_sword", name: "Old", lore: ["a", "b"], enchantments: [["sharpness", 2]]}, 4).id, out = [];
    const write = (at, value, options = {}) => {
      const text = at.startsWith("Item") ? at : custom + at;
      const result = items.write(currentEntity(id), path(text), value && parseSnbt(value), false, {textFormat: "snbt", ...options});
      out.push([result.success, look(currentEntity(id))]);
    };
    write('custom_data".k', "1");
    write('custom_name"', '"New"');
    write('lore"', '"c"', append(custom + 'lore"', nbt.string("c")));
    write('lore"[0]', '"z"');
    write("Item.id", '"minecraft:diamond_sword"');
    write('custom_name"');
    write('lore"');
    write("Item.components", '{"minecraft:custom_name":"Last"}');
    return out;
  },
  json() {
    const id = spawn({id: "minecraft:stick", name: "Old", lore: ["a"]}, 8).id;
    const write = (at, value, options = {}) => items.write(currentEntity(id), path(custom + at), value, false, {textFormat: "json", ...options}).success;
    const results = [write('custom_name"', nbt.string('"Old"')), write('custom_name"', nbt.string('{"text":"New"}')),
      write('lore"', nbt.list("end", [])), write('lore"', nbt.string("x"), append(custom + 'lore"', nbt.string('{"text":"one"}'))), write('lore"', nbt.string("x"), append(custom + 'lore"', nbt.string('{"text":"two"}')))];
    return [results, look(currentEntity(id))];
  },
  copy() {
    const from = spawn({id: "minecraft:iron_sword", name: "Kept", lore: ["l"], enchantments: [["sharpness", 3]]}, 12), id = spawn({id: "minecraft:stick"}, 16).id;
    const set = () => items.write(currentEntity(id), path("Item"), items.read(from, path("Item"))[0], false, {textFormat: "snbt"}).success;
    return [set(), set(), look(currentEntity(id))];
  },
  fire() {
    const entity = spawn({id: "minecraft:stick"}, 20), id = entity.id;
    entity.setOnFire(8, false);
    const before = entity.getComponent("minecraft:onfire")?.onFireTicksRemaining;
    items.write(entity, path("Item.count"), nbt.int(2), false, {});
    return [before ?? null, currentEntity(id).getComponent("minecraft:onfire")?.onFireTicksRemaining ?? null];
  },
  order() {
    const old = spawn({id: "minecraft:clock"}, 24).id;
    items.write(currentEntity(old), path("Item.count"), nbt.int(3), false, {});
    items.write(currentEntity(old), path("Item.count"), nbt.int(4), false, {});
    currentEntity(old).addTag("ordered");
    world.setDynamicProperty("old", old);
    return [currentEntity(old).id !== old, orderId(currentEntity(old).id) === old];
  },
  restarted() {
    const [entity] = dim().getEntities({tags: ["ordered"]});
    return entity ? orderId(entity.id) === world.getDynamicProperty("old") : null;
  },
};
system.afterEvents.scriptEventReceive.subscribe(async ({id, message}) => {
  if (id !== "probe:item") return;
  let reply;
  try {
    while (!dim().isChunkLoaded({x: 4, y: -50, z: 4})) await system.waitTicks(1);
    await system.waitTicks(10);
    reply = {op: message, result: operations[message]()};
  } catch (error) { reply = {op: message, error: String(error) + error.stack}; }
  console.warn("ITEM_WRITE " + JSON.stringify(reply));
});
`;

it("keeps what a write of a dropped item's stack does not change", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-item-write-"));
  try {
    cpSync(join(here, "../../../poc/stackable-item-data/pack/manifest.json"), join(pack, "manifest.json"));
    await build({stdin: {contents: probe, resolveDir: here, loader: "js"}, outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/*"]});
    let bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 63, 63]});
    const call = async (op: string) => {
      const from = bds.log.length;
      bds.console(`scriptevent probe:item ${op}`);
      await bds.waitForLog(line => line.includes(`ITEM_WRITE {"op":"${op}"`), 60_000, op);
      const reply = jsonLines<{result?: unknown; error?: string}>(bds.log, "ITEM_WRITE", from)[0]!;
      if (reply.error) throw Error(`${op}: ${reply.error}`);
      return reply.result;
    };
    try {
      const sword = {type: "minecraft:iron_sword", name: "Old", lore: ["a", "b"], data: ["minecraft:custom_data"], enchantments: [["sharpness", 2]]};
      const named = {...sword, name: "New"}, appended = {...named, lore: ["a", "b", "c"]}, replaced = {...appended, lore: ["z", "b", "c"]};
      const retyped = {...replaced, type: "minecraft:diamond_sword"}, unnamed = {...retyped, name: null}, plain = {...unnamed, lore: []};
      expect.soft(await call("edit")).toEqual([sword, named, appended, replaced, retyped, unnamed, plain,
        {...plain, name: "Last", data: [], enchantments: []}].map(stack => [true, stack]));
      expect.soft(await call("json")).toEqual([[false, true, true, true, true], {type: "minecraft:stick", name: "New", lore: ["one", "two"], data: [], enchantments: []}]);
      expect.soft(await call("copy")).toEqual([true, false, {type: "minecraft:iron_sword", name: "Kept", lore: ["l"], data: [], enchantments: [["sharpness", 3]]}]);
      const [before, after] = await call("fire") as (number | null)[];
      expect.soft(before).toBeGreaterThan(0);
      expect.soft(after).toBe(before);
      expect.soft(await call("order")).toEqual([true, true]);
      bds = await bds.restart();
      expect.soft(await call("restarted")).toBe(true);
    } finally { await bds.stop(); }
  } finally { rmSync(pack, {recursive: true, force: true}); }
});
