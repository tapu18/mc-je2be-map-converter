import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer, paths } from "@je2be/bridge";
import type { MappingTables } from "@je2be/core";
import { jsonLines } from "../../bridge/src/poc-kit.ts";
import { isDurable, isSingleStack } from "../../converter/src/item-restore.ts";

const here = dirname(fileURLToPath(import.meta.url));
const itemTypes = [...new Set((JSON.parse(readFileSync(paths.mappings, "utf8")) as MappingTables).items.map(({bedrockId}) => bedrockId))].sort();
const probe = `
import { ItemStack, system, world } from "@minecraft/server";
import { parseSnbt } from "@je2be/core";
import { buildStack } from "./item-command.ts";
import { blockNbt } from "./block-nbt.ts";
import { itemLore, storedItemComponents, storeItemComponents } from "./item-nbt.ts";
const ids = new Map(["stick", "paper", "apple", "iron_sword"].map(id => ["minecraft:" + id, "minecraft:" + id]));
const types = ["stick", "paper", "apple"], at = {x: 4, y: -50, z: 4};
const long = "引用\\" \\\\ %s 😀".repeat(200);
const lores = [undefined, ["Opens the gate"], ["first", ""], ["§cred", "x".repeat(990)]];
const data = text => ({type: "compound", value: new Map([["z", {type: "string", value: text}], ["a", {type: "short", value: 7}]])});
const flipped = text => ({type: "compound", value: new Map([...data(text).value].reverse())});
const make = (id, lore, text = "key", of = data) => buildStack({id: "minecraft:" + id, amount: 3, lore, customData: of(text)}, id => id);
const bare = (id, lore) => buildStack({id: "minecraft:" + id, amount: 3, lore}, id => id);
const dim = () => world.getDimension("overworld");
const chest = () => dim().getBlock(at).getComponent("minecraft:inventory").container;
const value = stack => { const tag = storedItemComponents(stack).value.get("minecraft:custom_data"); return tag && [tag.value.get("z").value, tag.value.get("a").type, tag.value.get("a").value]; };
const read = () => Array.from({length: 27}, (_, slot) => chest().getItem(slot)).flatMap(stack => stack ? [[stack.typeId.slice(10), value(stack)?.[0].length, value(stack)?.slice(1), itemLore(stack)]] : []);
const operations = {
  write() {
    dim().runCommand("setblock 4 -50 4 chest");
    let slot = 0;
    for (const id of types) for (const lore of lores) chest().setItem(slot++, make(id, lore));
    chest().setItem(slot++, make("stick", undefined, long));
    chest().setItem(slot++, make("stick", ["Opens the gate"], long));
    return read();
  },
  read,
  single: () => ${JSON.stringify(itemTypes)}.filter(id => !new ItemStack(id).isStackable),
  durable: () => ${JSON.stringify(itemTypes)}.filter(id => new ItemStack(id).hasComponent("minecraft:durability")),
  stacking() {
    return types.map(id => {
      const a = make(id, ["L"]), lines = a.getRawLore().length;
      const cleared = a.clone();
      storeItemComponents(cleared, {type: "compound", value: new Map()});
      const relored = buildStack({id: a.typeId, amount: 1, lore: ["M"]}, id => id, a.clone());
      return {lines, stackable: a.isStackable, sameData: a.isStackableWith(make(id, ["L"], "key", flipped)), otherData: a.isStackableWith(make(id, ["L"], "no")),
        plain: a.isStackableWith(bare(id, ["L"])), cleared: cleared.isStackableWith(bare(id, ["L"])) && cleared.getLore().join() === "L",
        relored: [itemLore(relored), value(relored)]};
    });
  },
  // Changing only the ID keeps the data and the lore, also between stackable and other items.
  retype() {
    const blocks = blockNbt(ids), results = [];
    for (const [from, to] of [["stick", "paper"], ["stick", "iron_sword"], ["iron_sword", "apple"]]) {
      chest().clearAll();
      const stack = buildStack({id: "minecraft:" + from, amount: 1, lore: ["L"], customData: data("key"), compared: parseSnbt('{"minecraft:item_name":"N","minecraft:enchantment_glint_override":1b}')}, id => id);
      chest().setItem(0, stack);
      const result = blocks.edit("minecraft:overworld", [at.x, at.y, at.z], root => {
        root.value.get("Items").value[0].value.set("id", {type: "string", value: "minecraft:" + to});
        return {success: true, result: 1};
      }, "snbt");
      const after = chest().getItem(0);
      results.push([result.success, after.typeId, itemLore(after), value(after), [...storedItemComponents(after).value.keys()].sort()]);
    }
    return results;
  },
};
system.afterEvents.scriptEventReceive.subscribe(async ({id, message}) => {
  if (id !== "probe:lore") return;
  let reply;
  try {
    while (!dim().isChunkLoaded(at)) await system.waitTicks(1);
    reply = {op: message, result: operations[message]()};
  } catch (error) { reply = {op: message, error: String(error) + error.stack}; }
  console.warn("LORE_DATA " + JSON.stringify(reply));
});
`;

it("keeps data on sticks, paper and apples over a restart without changing the lore", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-lore-data-"));
  try {
    cpSync(join(here, "../../../poc/stackable-item-data/pack/manifest.json"), join(pack, "manifest.json"));
    await build({stdin: {contents: probe, resolveDir: here, loader: "js"}, outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/*"]});
    let bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 63, 63]});
    const call = async (op: string) => {
      const from = bds.log.length;
      bds.console(`scriptevent probe:lore ${op}`);
      await bds.waitForLog(line => line.includes(`LORE_DATA {"op":"${op}"`), 60_000, op);
      const reply = jsonLines<{result?: unknown; error?: string}>(bds.log, "LORE_DATA", from)[0]!;
      if (reply.error) throw Error(`${op}: ${reply.error}`);
      return reply.result;
    };
    try {
      const long = '引用" \\ %s 😀'.length * 200, lores = [[], ["Opens the gate"], ["first", ""], ["§cred", "x".repeat(990)]];
      const expected = [...["stick", "paper", "apple"].flatMap(id => lores.map(lore => [id, 3, ["short", 7], lore])),
        ["stick", long, ["short", 7], []], ["stick", long, ["short", 7], ["Opens the gate"]]];
      expect(await call("write")).toEqual(expected);
      bds = await bds.restart();
      expect(await call("read")).toEqual(expected);
      const stacking = {lines: 1, stackable: true, sameData: true, otherData: false, plain: false, cleared: true, relored: [["M"], ["key", "short", 7]]};
      // The converter chooses the place for the data, and where to put `Unbreakable`, by these (#906).
      expect(await call("single")).toEqual(itemTypes.filter(isSingleStack));
      expect(await call("durable")).toEqual(itemTypes.filter(isDurable));
      expect(await call("stacking")).toEqual([stacking, stacking, stacking]);
      const kept = [["L"], ["key", "short", 7], ["minecraft:custom_data", "minecraft:enchantment_glint_override", "minecraft:item_name"]];
      expect(await call("retype")).toEqual(["paper", "iron_sword", "apple"].map(id => [true, "minecraft:" + id, ...kept]));
    } finally { await bds.stop(); }
  } finally { rmSync(pack, {recursive: true, force: true}); }
});
