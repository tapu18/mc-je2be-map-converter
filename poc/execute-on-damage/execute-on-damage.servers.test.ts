import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { SCRIPT_API_VERSION } from "@je2be/converter";
import { readBedrockLevelDat } from "@je2be/core";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { createDataPack, jsonLines } from "../../packages/bridge/src/poc-kit.ts";

it("measures Java attacker expiry, attribution, and interaction relations", async () => {
  const java = await JavaServer.startCarpet();
  try {
    const bot = "RelationProbe";
    const click = "as @e[type=interaction,tag=click,limit=1]";
    const clickRelation = (relation: "target" | "attacker") => java.exec(`execute ${click} on ${relation} if entity @s[name=${bot}]`);
    await java.exec("fill 0 89 0 31 89 15 stone");
    await java.spawnFakePlayer(bot, [4.5, 90, 4.5]);
    expect(await java.exec('summon interaction 4.5 90 6.5 {Tags:["click"],width:2.5f,height:1.5f}')).toContain("Summoned");
    expect(await clickRelation("target")).toBe("");
    expect(await clickRelation("attacker")).toBe("");
    await java.rightClickFakePlayer(bot, [4.5, 91, 6.5]);
    await expect.poll(() => clickRelation("target")).toContain("Test passed");
    expect(await clickRelation("attacker")).toBe("");
    expect(await java.exec(`execute ${click} run data remove entity @s interaction`)).toContain("Modified entity data");
    expect(await clickRelation("target")).toBe("");
    await java.exec(`player ${bot} attack once`);
    await expect.poll(() => clickRelation("attacker")).toContain("Test passed");
    expect(await clickRelation("target")).toBe("");
    expect(await java.exec(`execute ${click} run data remove entity @s attack`)).toContain("Modified entity data");
    expect(await clickRelation("attacker")).toBe("");

    await java.exec("tick freeze");
    for (const [tag, x] of [["victim", 8], ["first", 12], ["second", 16]] as const) {
      expect(await java.exec(`summon cow ${x} 90 8 {NoAI:1b,Tags:["${tag}"]}`)).toContain("Summoned");
    }
    const victim = "@e[tag=victim,limit=1]";
    const attacker = (tag: string) => java.exec(`execute as ${victim} on attacker if entity @s[tag=${tag}]`);
    const damage = async (cause: string) => expect(await java.exec(`damage ${victim} 1 ${cause}`)).toContain("Applied");
    const gameTime = async () => {
      const result = await java.exec("time query gametime");
      const tick = /is (\d+)/.exec(result)?.[1];
      if (!tick) throw Error(result);
      return Number(tick);
    };
    const step = async (count: number) => {
      const start = await gameTime();
      await java.exec(`tick step ${count}`);
      await expect.poll(gameTime, { timeout: 15_000 }).toBeGreaterThanOrEqual(start + count);
    };
    expect(await attacker("first")).toBe("");
    await damage("minecraft:mob_attack by @e[tag=first,limit=1]");
    expect(await attacker("first")).toContain("Test passed");
    await java.exec("scoreboard objectives add probe dummy");
    await java.exec(`execute as ${victim} on attacker run scoreboard players add @s probe 1`);
    expect(await java.exec("scoreboard players get @e[tag=first,limit=1] probe")).toMatch(/has 1\b/);
    await java.exec(`execute as ${victim} on attacker run damage @s 1 minecraft:generic`);
    expect(await java.exec("data get entity @e[tag=first,limit=1] Health")).toMatch(/: 9\.0f$/);

    await step(22);
    await damage("minecraft:fall");
    expect(await attacker("first")).toContain("Test passed");

    await step(22);
    expect(await java.exec('summon arrow 20 93 8 {NoGravity:1b,Tags:["arrow"]}')).toContain("Summoned");
    await damage("minecraft:arrow by @e[tag=arrow,limit=1] from @e[tag=second,limit=1]");
    expect(await attacker("second")).toContain("Test passed");
    expect(await attacker("first")).toBe("");
    await step(120);
    expect(await attacker("second")).toBe("");

    expect(await java.exec("gamerule minecraft:spawn_mobs false")).toContain("false");
    await java.exec("time set midnight");
    expect(await java.exec('summon iron_golem 18 90 12 {Tags:["hunter"]}')).toContain("Summoned");
    expect(await java.exec('summon zombie 25 90 12 {NoAI:1b,Tags:["prey"]}')).toContain("Summoned");
    expect(await java.exec("attribute @e[tag=hunter,limit=1] minecraft:movement_speed base set 0")).toContain("set");
    const target = "execute as @e[tag=hunter,limit=1] on target if entity @s[tag=prey]";
    expect(await java.exec(target)).toBe("");
    let targetResult = "";
    for (let attempt = 0; attempt < 20 && !targetResult.includes("Test passed"); attempt++) {
      await step(5);
      targetResult = await java.exec(target);
    }
    expect(targetResult).toContain("Test passed");
    expect(await java.exec("data get entity @e[tag=prey,limit=1] Health")).toMatch(/: 20\.0f$/);
  } finally {
    await java.stop();
  }
});

it("records attributed, unattributed, and projectile damage on stable BDS", async () => {
  const pack = createDataPack();
  try {
    const manifestPath = join(pack, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.modules.push({ type: "script", language: "javascript", uuid: randomUUID(), version: [0, 1, 0], entry: "scripts/main.js" });
    manifest.dependencies = [{ module_name: "@minecraft/server", version: SCRIPT_API_VERSION }];
    writeFileSync(manifestPath, JSON.stringify(manifest));
    await build({
      entryPoints: [fileURLToPath(new URL("./probe.ts", import.meta.url))],
      outfile: join(pack, "scripts/main.js"),
      bundle: true,
      format: "esm",
      external: ["@minecraft/server"],
    });

    const bds = await BedrockServer.start({ behaviorPacks: [pack], betaApis: false });
    try {
      for (const command of [
        "tickingarea add 0 89 0 31 100 15 damage_probe",
        "gamerule doMobSpawning false",
        "fill 0 89 0 30 89 15 stone",
      ]) expect((await bds.exec(command)).ok, command).toBe(true);
      const level = readBedrockLevelDat(readFileSync(join(paths.bedrockServer, "worlds", "je2be-test", "level.dat")));
      const experiments = level.root.tag.value.get("experiments");
      for (const flag of ["gametest", "experiments_ever_used", "saved_with_toggled_experiments"]) {
        const value = experiments?.type === "compound" ? experiments.value.get(flag)?.value : undefined;
        expect(value ?? 0, flag).toBe(0);
      }
      bds.console("scriptevent je2be:damage_probe");
      await bds.waitForLog(line => line.includes("DAMAGE_PROBE "), 30_000, "damage probe");
      const [result] = jsonLines(bds.log, "DAMAGE_PROBE");
      expect(result).toEqual({
        before: null,
        direct: "first",
        score: 1,
        retaliation: 1,
        unattributed: { hit: { cause: "fall", entity: false, projectile: false }, attacker: "first" },
        replacement: "second",
        ranged: { hit: { cause: "projectile", entity: true, projectile: true }, attacker: "first" },
        expired: { withoutLimit: "second", withLimit: null },
        removed: null,
        targetGetter: false,
        lastAttackerGetter: false,
      });
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(pack, { recursive: true, force: true });
  }
});
