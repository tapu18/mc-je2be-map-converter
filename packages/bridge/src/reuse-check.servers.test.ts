import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { INIT_LOG_MARK, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { BedrockServer } from "./bedrock.ts";
import { repoRoot } from "./paths.ts";
import { buildConvertedWorld } from "./scenario/run.ts";

// 使い回しの検証モード（#1517）が、変換したワールドのランタイムで実際に比べ、不一致で停止時に失敗すること。

let converted: Awaited<ReturnType<typeof buildConvertedWorld>>;
beforeAll(async () => {
  const { java } = JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as { java: { version: string } };
  await setupJavaGrammar(javaGrammarSources().find(({ version }) => version === java.version)!);
  converted = await buildConvertedWorld({
    id: "test/reuse-check", description: "reuse check", setup: ["scoreboard objectives add reuse dummy", "summon minecraft:armor_stand 4 -60 4 {NoGravity:1b}"], actions: [], observe: {},
    datapack: {
      functions: { "reuse:tick": [
        "execute if entity @e[type=minecraft:armor_stand] run say reuse",
        "execute if entity @e[type=minecraft:armor_stand] run scoreboard players add #seen reuse 1",
      ] },
      functionTags: { "minecraft:tick": { values: ["reuse:tick"] } },
    },
  }, []);
});
afterAll(() => { if (converted) rmSync(converted.work, { recursive: true, force: true }); });

const run = async () => {
  const logged = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const bds = await BedrockServer.start({ world: converted.world, worldSettings: "preserve", verifyReuse: true });
    let failure: unknown;
    try {
      await bds.waitForLog(line => line.includes(INIT_LOG_MARK), 30_000, "init pack");
      await bds.waitTicks(40);
    } finally { await bds.stop().catch((error: unknown) => { failure = error; }); }
    const line = logged.mock.calls.map(([text]) => String(text)).find(text => text.startsWith("JE2BE_REUSE_COUNTS "))!;
    return { counts: JSON.parse(line.slice("JE2BE_REUSE_COUNTS ".length)) as { hits: Record<string, number>; mismatches: number }, failure };
  } finally { logged.mockRestore(); }
};

it("compares what the runtime of a converted world reuses, and stops normally when it is current", async () => {
  const { counts, failure } = await run();
  expect(failure).toBeUndefined();
  expect(counts.mismatches).toBe(0);
  expect(counts.hits.entities).toBeGreaterThan(10);
});

it("fails the stop with the place of a listing that a command thought harmless made old", async () => {
  const pack = join(converted.world, "behavior_packs", "je2be_init"), manifest = join(pack, "manifest.json");
  const value = JSON.parse(readFileSync(manifest, "utf8")) as { modules: { type: string; entry?: string }[] };
  // `say` is on the list of commands that change no entity. Here it also spawns one.
  writeFileSync(join(pack, "scripts", "stale.js"), `import { world } from "@minecraft/server";
import { RuntimeSession } from "./main.js";
const run = RuntimeSession.prototype.runTracked;
let spawned = 0;
RuntimeSession.prototype.runTracked = function (context, native) {
  const result = run.call(this, context, native);
  if (native.command.includes("say reuse") && spawned++ === 0) world.getDimension("overworld").spawnEntity("minecraft:armor_stand", {x: 6, y: -60, z: 6});
  return result;
};
`);
  value.modules.find(({ type }) => type === "script")!.entry = "scripts/stale.js";
  writeFileSync(manifest, JSON.stringify(value));
  const { counts, failure } = await run();
  expect(counts.mismatches).toBe(1);
  expect(String(failure)).toMatch(/entities \{.*\} at function reuse:tick line \d+, after .*say reuse: \.1 kept nothing, read again/);
});
