import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { INIT_LOG_MARK, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { BedrockServer } from "./bedrock.ts";
import { repoRoot } from "./paths.ts";
import { buildConvertedWorld } from "./scenario/run.ts";

// 何も変えない関数の行を飛ばす試作（#1593）が、変換したワールドのランタイムで行を飛ばし、BE の変化に気づき、違いがあれば停止時に失敗すること。

let converted: Awaited<ReturnType<typeof buildConvertedWorld>>;
beforeAll(async () => {
  const { java } = JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as { java: { version: string } };
  await setupJavaGrammar(javaGrammarSources().find(({ version }) => version === java.version)!);
  converted = await buildConvertedWorld({
    id: "test/line-skips", description: "line skips", setup: ["scoreboard objectives add skips dummy", "setblock 2 -60 2 minecraft:stone", "summon minecraft:armor_stand 4 -60 4 {NoGravity:1b,Tags:[\"stand\"]}"], actions: [], observe: {},
    datapack: {
      functions: {
        "skips:tick": ["scoreboard players add #ticks skips 1", "say skips", "function skips:quiet"],
        "skips:quiet": [
          "execute if block 2 -60 2 minecraft:dirt run scoreboard players set #block skips 1",
          "execute if entity @e[type=minecraft:armor_stand,tag=stand,x=8,y=-60,z=4,distance=..1] run scoreboard players set #moved skips 1",
          "execute if entity @e[type=minecraft:armor_stand,tag=other] run scoreboard players set #tagged skips 1",
          "execute if score #tampered skips matches 1 run scoreboard players set #seen skips 1",
        ],
      },
      functionTags: { "minecraft:tick": { values: ["skips:tick"] } },
    },
  }, []);
});
afterAll(() => { if (converted) rmSync(converted.work, { recursive: true, force: true }); });

const run = async (skipLines: "skip" | "check", change?: (bds: BedrockServer) => Promise<unknown>) => {
  const logged = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const bds = await BedrockServer.start({ world: converted.world, worldSettings: "preserve", skipLines });
    let failure: unknown;
    try {
      await bds.waitForLog(line => line.includes(INIT_LOG_MARK), 30_000, "init pack");
      await bds.waitTicks(40);
      await change?.(bds);
    } finally { await bds.stop().catch((error: unknown) => { failure = error; }); }
    const line = logged.mock.calls.map(([text]) => String(text)).find(text => text.startsWith("JE2BE_SKIP_COUNTS "))!;
    return { counts: JSON.parse(line.slice("JE2BE_SKIP_COUNTS ".length)) as { ticks: number; ran: number; skipped: number; checked: number; mismatches: number }, failure };
  } finally { logged.mockRestore(); }
};

it("leaves out the lines that change nothing, until Bedrock changes what they read", async () => {
  const { counts, failure } = await run("skip", async bds => {
    for (const [command, holder] of [["setblock 2 -60 2 dirt", "#block"], ["tp @e[type=armor_stand,tag=stand] 8 -60 4", "#moved"], ["tag @e[type=armor_stand,tag=stand] add other", "#tagged"]] as const) {
      const seen = async () => (await bds.exec(`scoreboard players test ${holder} skips 1 1`)).result?.successCount === 1;
      expect(await seen(), holder).toBe(false);
      await bds.exec(command);
      await bds.waitTicks(5);
      expect(await seen(), holder).toBe(true);
    }
  });
  expect(failure).toBeUndefined();
  expect(counts.ticks).toBeGreaterThan(30);
  expect(counts.skipped).toBeGreaterThan(25);
});

it("runs every line when checking, and fails the stop with the line whose outcome was old", async () => {
  const quiet = await run("check");
  expect(quiet.failure).toBeUndefined();
  expect(quiet.counts.mismatches).toBe(0);
  expect(quiet.counts.checked).toBeGreaterThan(25);

  const pack = join(converted.world, "behavior_packs", "je2be_init"), manifest = join(pack, "manifest.json");
  const value = JSON.parse(readFileSync(manifest, "utf8")) as { modules: { type: string; entry?: string }[] };
  // `say` is on the list of commands that change nothing. Here it also writes a score behind the runtime's back, until the next synchronization.
  writeFileSync(join(pack, "scripts", "stale.js"), `import { RuntimeSession } from "./main.js";
const run = RuntimeSession.prototype.runTracked;
let said = 0;
RuntimeSession.prototype.runTracked = function (context, native) {
  if (native.command.includes("say skips") && ++said === 20) this.state.scores.objectives.get("skips").set("#tampered", 1);
  return run.call(this, context, native);
};
`);
  value.modules.find(({ type }) => type === "script")!.entry = "scripts/stale.js";
  writeFileSync(manifest, JSON.stringify(value));
  const { counts, failure } = await run("check");
  expect(counts.mismatches).toBeGreaterThan(0);
  expect(String(failure)).toMatch(/if score #tampered skips matches 1 .*: kept .*condition failed.*, ran /);
});
