import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { JavaServer } from "@je2be/bridge";
import { expect, it } from "vitest";

const bot = "ClickProbe";
const target = "@e[type=interaction,tag=probe,limit=1]";
const store = "probe:click";
const fields = ["interaction", "attack"] as const;

function writePack(dir: string) {
  const put = (path: string, value: unknown) => {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  };
  put("pack.mcmeta", { pack: { description: "#490 click observation", min_format: 121, max_format: 121 } });
  put("data/minecraft/tags/function/tick.json", { values: ["probe:watch"] });
  put("data/probe/advancement/click.json", {
    criteria: {
      click: { trigger: "minecraft:player_interacted_with_entity", conditions: { entity: { type: "minecraft:entity_properties", entity: "this", predicate: { "minecraft:entity_type": "minecraft:interaction" } } } },
    },
    rewards: { function: "probe:reward" },
  });
  put("data/probe/function/reward.mcfunction", [
    `execute store result storage ${store} trial.reward.tick long 1 run time query gametime`,
    `data modify storage ${store} trial.reward.value set from entity ${target} interaction`,
  ].join("\n"));
  put("data/probe/function/watch.mcfunction", fields.flatMap(field => {
    const seen = `trial.${field}`;
    const first = `execute unless data storage ${store} ${seen}.value if data entity ${target} ${field}`;
    return [
      `${first} store result storage ${store} ${seen}.tick long 1 run time query gametime`,
      `${first} run data modify storage ${store} ${seen}.value set from entity ${target} ${field}`,
    ];
  }).join("\n"));
}

function readLong(output: string): bigint {
  const match = /: (-?\d+)L\s*$/i.exec(output);
  if (!match) throw new Error(`Expected long, got ${output}`);
  return BigInt(match[1]!);
}

it("observes Java click NBT and whether Carpet reaches the advancement reward", async () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-interaction-java-"));
  try {
    writePack(dir);
    const java = await JavaServer.startCarpet({ datapacks: [dir] });
    try {
      await java.exec("fill 2 79 2 8 79 8 stone");
      await java.spawnFakePlayer(bot, [4.5, 80, 4.5]);
      const uuid = (await java.exec(`data get entity ${bot} UUID`)).match(/\[I;[^\]]+\]/)?.[0];
      expect(uuid).toBeDefined();
      const fromEntity = (path: string) => java.exec(`data get entity ${target} ${path}`);
      const fromStorage = (path: string) => java.exec(`data get storage ${store} trial.${path}`);
      for (const response of [0, 1]) {
        expect(await java.exec(`summon interaction 4.5 80 6.5 {Tags:["probe"],width:2.5f,height:1.5f,response:${response}b}`)).toContain("Summoned");
        expect(await fromEntity("response")).toContain(`: ${response}b`);
        await java.exec(`data modify storage ${store} trial set value {}`);
        await java.exec(`advancement revoke ${bot} only probe:click`);
        await java.rightClickFakePlayer(bot, [4.5, 81, 6.5]);
        for (const field of fields) {
          if (field === "attack") await java.exec(`player ${bot} attack once`);
          await expect.poll(() => fromStorage(`${field}.value.player`)).toContain(uuid);
          expect(await fromEntity(`${field}.player`)).toContain(uuid);
          const written = readLong(await fromEntity(`${field}.timestamp`));
          expect(readLong(await fromStorage(`${field}.value.timestamp`))).toBe(written);
          const readAt = readLong(await fromStorage(`${field}.tick`));
          expect([0n, 1n]).toContain(readAt - written);
          // Carpet calls the entity directly and bypasses the interaction packet handler.
          expect(await fromStorage("reward")).toContain("no elements matching");
          expect(await java.exec(`execute if entity @a[name=${bot},advancements={probe:click=true}]`)).toContain("Test failed");
          if (field === "interaction") {
            // Positive control for the fixture. A grant runs the reward, bypassing the click trigger.
            expect(await java.exec(`advancement grant ${bot} only probe:click`)).toContain("Granted");
            expect(await fromStorage("reward.value.player")).toContain(uuid);
            expect(readLong(await fromStorage("reward.value.timestamp"))).toBe(written);
            expect(readLong(await fromStorage("reward.tick"))).toBeGreaterThanOrEqual(written);
            await java.exec(`advancement revoke ${bot} only probe:click`);
            await java.exec(`data remove storage ${store} trial.reward`);
          }
          expect(await java.exec(`execute if entity @e[type=interaction,tag=probe,nbt={${field}:{player:${uuid}}}] if data entity ${target} ${field}.timestamp`)).toContain("Test passed");
          expect(await java.exec(`data remove entity ${target} ${field}`)).toContain("Modified entity data");
          expect(await fromEntity(field)).toContain("no elements matching");
        }
        await java.exec(`kill ${target}`);
      }
    } finally {
      await java.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
