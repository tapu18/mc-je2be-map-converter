import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { fixedJavaVersion, INIT_LOG_MARK, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { readBedrockLevelDat, writeBedrockLevelDat } from "@je2be/core";
import { BedrockServer } from "./bedrock.ts";
import { buildConvertedWorld } from "./scenario/run.ts";
import { loadScenarios } from "./scenario/load.ts";
import { paths } from "./paths.ts";

const betaFlags = ["gametest", "experiments_ever_used", "saved_with_toggled_experiments"] as const;
const readLevel = (dir: string) => readBedrockLevelDat(new Uint8Array(readFileSync(join(dir, "level.dat"))));
const saved = join(paths.bedrockServer, "worlds", "je2be-test");

function expectBetaFlags(dir: string, enabled: boolean) {
  const experiments = readLevel(dir).root.tag.value.get("experiments");
  for (const flag of betaFlags) {
    const value = experiments?.type === "compound" ? experiments.value.get(flag)?.value : undefined;
    if (enabled) expect(value, flag).toBe(1);
    else expect(value ?? 0, flag).toBe(0);
  }
}

it("runs the generated pack with Beta APIs disabled and persists state across a restart", async () => {
  const grammar = javaGrammarSources().find(source => source.version === fixedJavaVersion)!;
  await setupJavaGrammar(grammar);
  const scenario = loadScenarios().find(s => s.id === "convert/scores-chain")!;
  const converted = await buildConvertedWorld({
    ...scenario,
    actions: [...scenario.actions, {commandBlocks: [{
      pos: [10, -60, 2], kind: "impulse", facing: "south", alwaysActive: false,
      command: "execute as @e[type=cow] on target run scoreboard players set kept t 0",
    }]}],
    datapack: { functions: {
      "stable:run": [
        "data modify storage stable:probe value set value 17",
        "schedule function stable:item 1t",
      ],
      "stable:item": [
        "item replace block 8 -60 8 container.0 with minecraft:diamond 4",
        "execute if items block 8 -60 8 container.0 minecraft:diamond[count~4] run scoreboard players set #item t 1",
      ],
      "stable:read": ["execute store result score #stored t run data get storage stable:probe value"],
      "stable:unsupported": ["execute as @e[type=cow] on target run scoreboard players set kept t 0"],
    } },
  }, []);
  try {
    expect(converted.report.datapacks.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({reason: "execute on target unsupported", command: expect.stringContaining("on target")}),
    ]));
    expect(converted.report.commands?.chains).toContainEqual(expect.objectContaining({
      head: {dimension: "minecraft:overworld", pos: [10, -60, 2]},
      status: "unsupported", reason: "unsupported execute on target (stable Script API)",
    }));
    expectBetaFlags(converted.world, false);
    const root = readLevel(converted.world).root.tag.value;
    for (const key of ["cheatsEnabled", "commandsEnabled", "commandblocksenabled"]) expect(root.get(key)?.value).toBe(1);
    const options = { worldSettings: "preserve", tickingArea: false } as const;
    let bds = await BedrockServer.start({ world: converted.world, ...options });
    const scores = async () => {
      const response = await bds.request<{ objective: string; scores: { participant: string; score: number }[] }[]>("scores");
      return Object.fromEntries(response.result?.find(o => o.objective === "t")?.scores.map(s => [s.participant, s.score]) ?? []);
    };
    const run = (name: string) => bds.exec(`je2be:run "stable:${name}" 8 -60 8 8 -60 9 overworld`);
    try {
      await bds.waitForLog(l => l.includes(INIT_LOG_MARK), 10_000, "generated init pack");
      expect(await scores()).toMatchObject({ kept: 42 });
      bds.console("tickingarea list all-dimensions");
      await bds.waitForLog(l => /No ticking areas exist/i.test(l), 3000, "no observation ticking areas");
      expect((await bds.exec("tickingarea add circle 8 -60 8 1 stable_probe")).ok).toBe(true);
      await expect.poll(async () => (await bds.request("loaded", {pos: [8, -60, 8]})).result).toBe(true);
      expect((await bds.exec("setblock 8 -60 8 chest")).ok).toBe(true);
      expect((await run("run")).ok).toBe(true);
      await expect.poll(scores).toMatchObject({ "#item": 1 });
      expect((await bds.exec("summon cow 9 -60 8")).ok).toBe(true);
      bds.console('je2be:run "stable:unsupported" 8 -60 8 8 -60 9 overworld');
      await bds.waitForLog(l => l.includes("unsupported execute on target"), 5000, "unsupported execute on target diagnostic");
      expect(await scores()).toMatchObject({ kept: 42 });
      expect((await bds.exec("scoreboard players set kept t 99")).ok).toBe(true);
      bds = await bds.restart();
      await bds.waitForLog(l => l.includes("[je2be] datapacks loaded:"), 10_000, "runtime after reopen");
      expect((await run("read")).ok).toBe(true);
      await expect.poll(scores).toMatchObject({ kept: 99, "#stored": 17 });
      expect(bds.log.some(l => l.includes(INIT_LOG_MARK))).toBe(false);
    } finally { await bds.stop(); }
    expectBetaFlags(saved, false);

    const missing = join(converted.work, "without-init");
    cpSync(converted.world, missing, { recursive: true });
    writeFileSync(join(missing, "world_behavior_packs.json"), "[]");
    const noInit = await BedrockServer.start({ world: missing, ...options });
    try {
      expect((await noInit.request<unknown[]>("scores")).result).toEqual([]);
      expect(noInit.log.some(l => l.includes(INIT_LOG_MARK))).toBe(false);
    } finally { await noInit.stop(); }

    const beta = await BedrockServer.start({ world: converted.world, ...options, betaApis: true });
    try {
      await beta.waitForLog(l => l.includes(INIT_LOG_MARK), 10_000, "generated init pack in experimental world");
      expect(beta.log.some(l => /Experiment\(s\) active:.*\bgtst\b/.test(l))).toBe(true);
      expect((await beta.exec("scoreboard players set kept t 123")).ok).toBe(true);
    } finally { await beta.stop(); }
    expectBetaFlags(saved, true);

    const cleared = join(converted.work, "cleared-experiments");
    cpSync(saved, cleared, { recursive: true });
    const dat = readLevel(cleared);
    const experiments = dat.root.tag.value.get("experiments");
    if (experiments?.type !== "compound") throw new Error("missing experiments after saving with Beta APIs");
    for (const flag of betaFlags) experiments.value.delete(flag);
    writeFileSync(join(cleared, "level.dat"), writeBedrockLevelDat(dat));

    bds = await BedrockServer.start({ world: cleared, ...options });
    try {
      expect(await scores()).toMatchObject({ kept: 123 });
      expect(bds.log.some(l => /Experiment\(s\) active:.*\bgtst\b/.test(l))).toBe(false);
      await bds.waitForLog(l => l.includes("[je2be] datapacks loaded:"), 10_000, "runtime after reopening without experiments");
      expect(bds.log.some(l => l.includes(INIT_LOG_MARK))).toBe(false);
    } finally { await bds.stop(); }
    expectBetaFlags(saved, false);
  } finally { rmSync(converted.work, { recursive: true, force: true }); }
});
