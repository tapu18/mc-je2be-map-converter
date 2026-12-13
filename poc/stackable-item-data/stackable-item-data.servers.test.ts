// #966: スタック可能アイテムにデータを持たせる候補を BDS で比べる。JE2BE_ITEM_DATA_RESULTS に出力先を渡すと結果を書き出す。
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer } from "@je2be/bridge";
import { buildMcstructure, nbt } from "@je2be/core";
import { jsonLines, writeStructure } from "../../packages/bridge/src/poc-kit.ts";
import type { Operation } from "./probe.ts";

const here = dirname(fileURLToPath(import.meta.url));

/** A chest with sticks that hold a dynamic property. Scripts can not write one to a stackable item. */
function propertyChest(module: string, header: string): Uint8Array {
  const stick = (slot: number, uuid: string, value: string) => nbt.compound({
    Count: nbt.byte(5), Damage: nbt.short(0), Name: nbt.string("minecraft:stick"), Slot: nbt.byte(slot), WasPickedUp: nbt.byte(0),
    tag: nbt.compound({DynamicProperties: nbt.compound({[uuid]: nbt.compound({data: nbt.string(value)})})}),
  });
  return buildMcstructure({size: [1, 1, 1], blocks: [{pos: [0, 0, 0], name: "minecraft:chest", blockEntity: nbt.compound({
    id: nbt.string("Chest"), isMovable: nbt.byte(1), Items: nbt.list("compound", [stick(0, module, "a"), stick(1, module, "b"), stick(2, header, "c")]),
  })}]});
}

it("keeps data on stackable items in lore, names and injected dynamic properties", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-stackable-"));
  try {
    cpSync(join(here, "pack"), pack, {recursive: true});
    const manifest = JSON.parse(readFileSync(join(pack, "manifest.json"), "utf8")) as {header: {uuid: string}; modules: {uuid: string}[]};
    writeStructure(pack, "property", propertyChest(manifest.modules[0]!.uuid, manifest.header.uuid));
    await build({entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/*"]});
    let bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 63, 63]});
    const results: Record<string, unknown> = {};
    const call = async (op: Operation) => {
      const from = bds.log.length;
      bds.console(`scriptevent probe:item ${op}`);
      await bds.waitForLog(line => line.includes(`ITEM_DATA {"op":"${op}"`), 90_000, op);
      const reply = jsonLines<{result?: unknown; error?: string}>(bds.log, "ITEM_DATA", from)[0]!;
      if (reply.error) throw Error(`${op}: ${reply.error}`);
      return results[op] = reply.result;
    };
    try {
      for (const op of ["setup", "types", "limits", "custom", "hopper", "dropped", "player"] as const) await call(op);
      bds = await bds.restart();
      await call("saved");
    } finally {
      const output = process.env.JE2BE_ITEM_DATA_RESULTS;
      if (output) writeFileSync(output, JSON.stringify(results, null, 2) + "\n");
      await bds.stop();
    }
    expect(results).toEqual(JSON.parse(readFileSync(join(here, "results.json"), "utf8")));
  } finally { rmSync(pack, {recursive: true, force: true}); }
});
