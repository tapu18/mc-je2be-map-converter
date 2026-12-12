import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { writeInitPack } from "@je2be/converter";
import type { CommandResult, MappingTables } from "@je2be/core";
import { expect, it } from "vitest";
import { floor, itemSpawns, killCommand, killProbes, probes, probeTag, selectorCommand, selectorGolden, selectorParser, unsupportedProbe } from "../../bridge/src/scenario/entity-nbt-selector.ts";
import { jsonLines, waitForLog } from "../../bridge/src/poc-kit.ts";
import { javaTicks } from "../../bridge/src/scenario/run.ts";
import { repoRoot } from "../../bridge/src/paths.ts";

it("matches Java's dropped item, negated and ground NBT selectors and kills in BDS", async () => {
  const java = await JavaServer.start();
  const javaCounts: Record<string, number> = {};
  const javaKills: Record<string, number> = {};
  try {
    await java.exec("tick freeze");
    await java.exec(floor);
    for (const {id, count, x, y} of itemSpawns) {
      expect(await java.exec(`summon item ${x} ${y} 3.5 {Tags:["${probeTag}"],PickupDelay:32767s,Item:{id:"${id}",count:${count}}}`))
        .toContain("Summoned");
    }
    await javaTicks(java, 30);
    for (const [name, args] of Object.entries(probes)) {
      const response = await java.exec(selectorCommand(args));
      const match = /^Test passed\. Count: (\d+)$/.exec(response);
      if (!match) expect(response, name).toMatch(/^Test failed[.]?$/);
      javaCounts[name] = match ? Number(match[1]) : 0;
    }
    for (const [name, args] of Object.entries(killProbes)) {
      const response = await java.exec(killCommand(args));
      const many = /^Killed (\d+) entities$/.exec(response);
      if (!many && !response.startsWith("Killed ")) expect(response, name).toBe("No entity was found");
      javaKills[name] = many ? Number(many[1]) : response.startsWith("Killed ") ? 1 : 0;
    }
    const left = /^Test passed\. Count: (\d+)$/.exec(await java.exec(selectorCommand("")));
    javaKills.remaining = left ? Number(left[1]) : 0;
  } finally { await java.stop(); }
  const javaVersion = JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")).java.version;
  const observed = {java: javaVersion, counts: javaCounts, kills: javaKills};
  if (process.env.JE2BE_RECORD === "1") writeFileSync(selectorGolden, JSON.stringify(observed, null, 2) + "\n");
  else expect(observed).toEqual(JSON.parse(readFileSync(selectorGolden, "utf8")));

  const root = mkdtempSync(join(tmpdir(), "je2be-nbt-selector-"));
  try {
    const {items} = JSON.parse(readFileSync(paths.mappings, "utf8")) as MappingTables;
    writeInitPack(root, [], [], undefined, "[]", [], {}, items);
    const pack = join(root, "behavior_packs", "je2be_init");
    const main = join(pack, "scripts", "main.js");
    renameSync(main, join(pack, "scripts", "runtime.js"));
    const parse = selectorParser();
    const commands = Object.fromEntries(Object.entries(probes).map(([name, args]) => [name, parse(selectorCommand(args))]));
    const kills = Object.fromEntries(Object.entries(killProbes).map(([name, args]) => [name, parse(killCommand(args))]));
    const wire = JSON.stringify({commands, kills, remaining: parse(selectorCommand("")), unsupported: parse(unsupportedProbe)}, (_key, value) =>
      value instanceof Map ? {entries: [...value]} : value);
    writeFileSync(main, `
import { ItemStack, system, world } from "@minecraft/server";
import { RuntimeSession } from "./runtime.js";
import { itemIds } from "./data.js";
const { commands, kills, remaining, unsupported } = JSON.parse(${JSON.stringify(wire)}, (_key, v) =>
  v?.entries && Array.isArray(v.entries) ? new Map(v.entries) : v);
system.afterEvents.scriptEventReceive.subscribe(({id}) => {
  if (id !== "je2be:selector_probe") return;
  const dimension = world.getDimension("overworld");
  dimension.runCommand(${JSON.stringify(floor)});
  for (const {id, count, x, y} of ${JSON.stringify(itemSpawns)}) {
    dimension.spawnItem(new ItemStack(id, count), {x, y, z: 3.5}).addTag(${JSON.stringify(probeTag)});
  }
  system.runTimeout(() => {
    const runtime = new RuntimeSession(undefined, undefined, {itemIds});
    const run = command => runtime.execute(command).core;
    const results = Object.fromEntries(Object.entries(commands).map(([name, command]) => [name, run(command)]));
    const unsupportedResult = run(unsupported);
    // Kills run after the selector probes because they remove the items those probes count.
    const killed = Object.fromEntries(Object.entries(kills).map(([name, command]) => [name, run(command)]));
    console.warn("NBT_SELECTOR " + JSON.stringify({results, unsupported: unsupportedResult, killed, remaining: run(remaining)}));
  }, 30);
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack]});
    try {
      await bds.request("ping");
      await bds.exec("tickingarea add 0 89 0 15 210 15 nbt_selector");
      bds.console("scriptevent je2be:selector_probe");
      await waitForLog(bds.log, line => line.includes("NBT_SELECTOR ")).catch(() => { throw Error(bds.log.join("\n")); });
      const [result] = jsonLines<{results: Record<string, CommandResult>; unsupported: CommandResult; killed: Record<string, CommandResult>; remaining: CommandResult}>(bds.log, "NBT_SELECTOR");
      expect(result?.results).toEqual(Object.fromEntries(Object.entries(javaCounts).map(([name, count]) => [name,
        count ? {success: true, result: count} : {success: false, error: "condition failed"},
      ])));
      const {remaining, ...killCounts} = javaKills;
      expect(result?.killed).toEqual(Object.fromEntries(Object.entries(killCounts).map(([name, count]) => [name,
        count ? {success: true, result: count} : {success: false, error: "no entity was found"},
      ])));
      expect(result?.remaining).toEqual({success: true, result: remaining});
      expect(result?.unsupported).toEqual({success: false, error: expect.stringContaining("unsupported entity NBT: nbt= cannot read Item.components")});
    } finally { await bds.stop(); }
  } finally { rmSync(root, {recursive: true, force: true}); }
});
