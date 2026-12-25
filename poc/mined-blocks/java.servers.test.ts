import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { minedTools, unminedBlocks } from "@je2be/core";
import { withBot } from "../tellraw-click/java-client.ts";
import { paths } from "../../packages/bridge/src/paths.ts";
import { loadScenarioDatapack, startScenarioJava } from "../../packages/bridge/src/scenario/datapack.ts";

const golden = new URL("../../packages/core/src/runtime/mined-tools.ts", import.meta.url);
const bot = "MinedProbe";
const short = (id: string) => id.replace("minecraft:", "");

function moduleSource(groups: [string, string[]][], unmined: string[]): string {
  const wrap = (ids: string[]) => {
    const lines = [""];
    for (const id of ids) {
      if (lines.at(-1)!.length + id.length > 150) lines.push("");
      lines[lines.length - 1] += (lines.at(-1) ? " " : "") + id;
    }
    return lines.map(line => `    ${JSON.stringify(line)},`).join("\n");
  };
  return `// Written by poc/mined-blocks/java.servers.test.ts with JE2BE_RECORD=1. Do not edit.
// Java counts minecraft.mined only when the held item is right for the block (#1425).

/** The tools with which Java counts a mined block (empty: any item), and the blocks, as space-separated IDs. */
export const minedTools: readonly (readonly [tools: string, blocks: readonly string[]])[] = [
${groups.map(([tools, blocks]) => `  [${JSON.stringify(tools)}, [\n${wrap(blocks)}\n  ]],`).join("\n")}
];

/** The blocks that Java did not count with any tool in survival mode. */
export const unminedBlocks: readonly string[] = [
${wrap(unmined).replace(/^ {2}/gm, "")}
];
`;
}

it("knows the tools with which Java counts each mined block (#1425)", async () => {
  const report = (name: string) => JSON.parse(readFileSync(join(dirname(paths.commandsReport), name), "utf8"));
  // A dug dragon egg teleports, which makes its own count random and drops blocks without support where it lands.
  const blocks = Object.keys(report("blocks.json")).filter(id => id !== "minecraft:dragon_egg").sort();
  const items = Object.keys(report("registries.json")["minecraft:item"].entries);
  const tools = ["hand", ...items.filter(id => /_(pickaxe|axe|shovel|hoe|sword)$|:shears$/.test(id)).map(short).sort()];
  const width = Math.ceil(Math.sqrt(blocks.length));
  const at = (index: number): [number, number, number] => [(index % width) * 2, 80, Math.floor(index / width) * 2];
  const center = width - 1;
  const objective = (index: number) => `m${index}`;
  const datapack = {functions: {
    "probe:init": blocks.map((id, i) => `scoreboard objectives add ${objective(i)} minecraft.mined:${id.replace(":", ".")}`),
    "probe:place": blocks.map((id, i) => `setblock ${at(i).join(" ")} ${id} strict`),
    ...Object.fromEntries(tools.map((tool, t) => [`probe:collect${t}`, [
      ...blocks.map((_, i) => `execute if score ${bot} ${objective(i)} matches 1 run scoreboard players set #${tool} ${objective(i)} 1`),
      // A score above 1 or a block that stays shows a broken measurement.
      ...blocks.map((_, i) => `execute if score ${bot} ${objective(i)} matches 2.. run scoreboard players set #twice ${objective(i)} 1`),
      ...blocks.map((id, i) => `execute if block ${at(i).join(" ")} ${id} run scoreboard players set #left ${objective(i)} 1`),
      `scoreboard players reset ${bot}`,
    ]])),
  }};
  const java = await startScenarioJava(datapack);
  const counted = new Map<string, string[]>();
  const left: string[] = [];
  try {
    const run = (command: string) => java.exec(command);
    await loadScenarioDatapack(java, datapack, []);
    await run("forceload add 0 0 80 80");
    await run("gamerule block_drops false");
    await run("difficulty peaceful");
    await run("function probe:init");
    // Breaking a redstone torch updates blocks two away, which would drop a wire without support.
    await run(`fill 0 79 0 ${width * 2} 79 ${width * 2} stone`);
    await run(`setblock ${center} 89 ${center} stone`);
    await withBot(java, bot, undefined, async client => {
      await run(`gamemode survival ${bot}`);
      await run(`tp ${bot} ${center + 0.5} 90 ${center + 0.5}`);
      await run(`attribute ${bot} block_interaction_range base set 64`);
      await run(`attribute ${bot} block_break_speed base set 1024`);
      await run(`effect give ${bot} haste infinite 255 true`);
      await run("tick freeze");
      for (const [t, tool] of tools.entries()) {
        await run(`item replace entity ${bot} weapon.mainhand with ${tool === "hand" ? "air" : `${tool}[unbreakable={}]`}`);
        await run("function probe:place");
        const acknowledged = client.acknowledged;
        for (const i of blocks.keys()) client.startDigging(at(i));
        // The server acknowledges the last sequence of a tick, so poll until no more arrive.
        await expect.poll(() => client.acknowledged, {timeout: 5000}).toBeGreaterThan(acknowledged);
        for (let seen = -1; seen !== client.acknowledged;) { seen = client.acknowledged; await new Promise(resolve => setTimeout(resolve, 200)); }
        await run(`function probe:collect${t}`);
      }
    });
    const scores = (await java.dump({scores: true})).scores!;
    for (const [i, id] of blocks.entries()) {
      const holders = scores.find(entry => entry.objective === objective(i))!.scores.map(score => score.participant);
      expect(holders, id).not.toContain("#twice");
      counted.set(short(id), tools.filter(tool => holders.includes(`#${tool}`)));
      if (holders.includes("#left")) left.push(short(id));
    }
  } finally { await java.stop(); }
  const groups = new Map<string, string[]>(), unmined: string[] = [];
  for (const [id, used] of counted) {
    if (!used.length) unmined.push(id);
    else {
      const key = used.length < tools.length ? used.join(" ") : "";
      groups.set(key, [...groups.get(key) ?? [], id]);
    }
  }
  console.log(`MINED left=${left.join(" ")}\nunmined=${unmined.join(" ")}\n${[...groups].map(([used, ids]) => `${used || "any"}: ${ids.length}`).join("\n")}`);
  // The blocks that never count are those that did not break.
  expect(unmined).toEqual(left);
  expect(left.filter(id => !unmined.includes(id))).toEqual([]);
  // No block counts by hand but not with some tool: a gap is a block that dropped before it was dug.
  expect([...groups].filter(([used]) => used.startsWith("hand"))).toEqual([]);
  const sorted = [...groups].sort(([a], [b]) => a < b ? -1 : 1);
  if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, moduleSource(sorted, unmined));
  else {
    expect(sorted).toEqual(minedTools.map(([used, ids]) => [used, ids.flatMap(line => line.split(" "))]));
    expect(unmined).toEqual(unminedBlocks.flatMap(line => line.split(" ")));
  }
}, 180_000);
