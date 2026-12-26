// #1569: 地形変換と対応表で食い違うブロックの状態を、BDS がどう使い、同じ操作で Java がどの状態にするか。
// JE2BE_STATES_RECORD=1 で結果を書き直す。変換後の照合は scenarios/convert/terrain-states。
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, jsonLines } from "@je2be/bridge";
import { body, column, columns, placements, room, vines } from "./cases.ts";

const here = dirname(fileURLToPath(import.meta.url)), file = join(here, "results.json");
function check(key: "bedrock" | "java", value: unknown): void {
  const results = (() => { try { return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>; } catch { return {}; } })();
  if (process.env.JE2BE_STATES_RECORD) writeFileSync(file, JSON.stringify({...results, [key]: value}, null, 1) + "\n");
  else expect(value).toEqual(results[key]);
}

it("records what Bedrock makes of the states", async () => {
  const pack = mkdtempSync(join(tmpdir(), "je2be-states-"));
  try {
    cpSync(join(here, "pack"), pack, {recursive: true});
    await build({entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/*"]});
    const bds = await BedrockServer.start({behaviorPacks: [pack], betaApis: true, tickingArea: [0, 0, 63, 63]});
    try {
      bds.console("scriptevent probe:states");
      await bds.waitForLog(line => /STATE_(DONE|FAILED)|ran with error/.test(line), 90_000, "probe");
    } finally { await bds.stop(); }
    const result = Object.assign({}, ...jsonLines<Record<string, unknown>>(bds.log, "STATE_RESULT")) as Record<string, unknown>;
    expect(Object.keys(result), bds.log.join("\n")).toHaveLength(6);
    check("bedrock", result);
  } finally { rmSync(pack, {recursive: true, force: true}); }
}, 150_000);

it("records the states that Java gives to the same placements and vines", async () => {
  const java = await JavaServer.startCarpet();
  try {
    const run = (command: string) => java.exec(command);
    await run("forceload add 0 0 63 63");
    await java.waitGameTicks(20);
    await run("gamerule minecraft:random_tick_speed 0");
    await java.spawnFakePlayer("States", [30, -60, 43]);
    await run("gamemode creative States");
    for (const {item, support, supportBlock, player, yaw, pitch} of placements) {
      await run(`setblock ${support.join(" ")} ${supportBlock}`);
      if (player[1] > -60) await run(`setblock ${Math.floor(player[0])} ${player[1] - 1} ${Math.floor(player[2])} stone`);
      await run(`item replace entity States weapon.mainhand with ${item}`);
      await run(`tp States ${player.join(" ")} ${yaw} ${pitch}`);
      await java.waitGameTicks(2);
      await run("player States use once");
      await java.waitGameTicks(3);
    }
    const all = vines.flatMap((vine, kind) => Array.from({length: columns}, (_, n) => ({vine, first: column(kind, n)})));
    for (const {vine, first: [x, y, z]} of all) {
      if (vine.name === "kelp") { await run(`fill ${x - 1} -60 ${z - 1} ${x + 1} ${-60 + room} ${z + 1} glass`); await run(`fill ${x} -60 ${z} ${x} ${-60 + room} ${z} water`); }
      await run(`setblock ${x} ${y - vine.dy} ${z} ${vine.root}`);
      for (let i = 0; i <= body; i++) await run(`setblock ${x} ${y + i * vine.dy} ${z} ${i < body ? vine.java[0] : vine.java[1] + "[age=25]"}`);
      await run(`setblock ${x} ${y + body * vine.dy} ${z} ${vine.name === "kelp" ? "water" : "air"}`);
    }
    await java.waitGameTicks(5);
    const lengths = async () => {
      const blocks = (await java.dump({blocks: {from: [0, -61, 44], to: [63, -48, 63]}})).blocks!;
      return Object.fromEntries(vines.map((vine, kind) => [vine.name, Array.from({length: columns}, (_, n) => {
        const [x, y, z] = column(kind, n), found: string[] = [];
        for (let i = 0; i <= room; i++) { const b = blocks.find(b => b.pos[0] === x && b.pos[1] === y + i * vine.dy && b.pos[2] === z); if (!b || !(vine.java as readonly string[]).includes(b.type.replace("minecraft:", ""))) break; found.push(b.type.replace("minecraft:", "")); }
        return found;
      })]));
    };
    const left = await lengths();
    await run("gamerule minecraft:random_tick_speed 1000");
    await java.waitGameTicks(300);
    await run("gamerule minecraft:random_tick_speed 0");
    const grown = await lengths();
    const blocks = (await java.dump({blocks: {from: [0, -61, 0], to: [63, -56, 43]}})).blocks!;
    check("java", {
      placed: Object.fromEntries(placements.map(({name, cell}) => {
        const block = blocks.find(b => b.pos.every((v, i) => v === cell[i]));
        return [name, block ? {[block.type.replace("minecraft:", "")]: block.states} : "none"];
      })),
      // Each new tip takes a random age.
      cutVines: Object.fromEntries(vines.map(({name}) => [name, {left: left[name]![0], grows: grown[name]!.some(list => list.length > body)}])),
    });
  } finally { await java.stop(); }
}, 150_000);
