import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { fixedJavaVersion, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { writeWorldZip } from "@je2be/converter/zip";
import { paths, repoRoot } from "./paths.ts";
import { startScenarioJava } from "./scenario/datapack.ts";

type Reasons = Record<string, Record<string, { events: number; lines: number }>>;
interface Observed {
  observationCompleted: boolean;
  failureReasons: { tick: Reasons };
  stats: Record<"runTick" | "withCommit", { ticks: number; median: number }>;
}

/** A made-up world whose tick function fails for a known set of reasons (#1283). */
it("counts failures of a synthetic world by fixed reason in smoke:corpus", async () => {
  await setupJavaGrammar(javaGrammarSources().find((source) => source.version === fixedJavaVersion)!);
  const work = mkdtempSync(join(paths.servers, "smoke-corpus-"));
  try {
    const java = await startScenarioJava({ functions: {} });
    try {
      await java.exec("forceload add 0 0");
      await java.exec("setblock 4 -58 4 minecraft:stone");
      // Bedrock keeps an item frame as a block that Java does not have.
      await java.exec("summon minecraft:item_frame 4 -58 5 {Facing:3b,Fixed:1b}");
      await java.dump({});
    } finally { await java.stop(); }
    const world = join(work, "source", "world");
    cpSync(join(paths.javaServer, "je2be-test"), world, { recursive: true });
    const pack = join(world, "datapacks", "je2be-scenario");
    const write = (path: string, body: string) => { mkdirSync(dirname(join(pack, path)), { recursive: true }); writeFileSync(join(pack, path), body); };
    write("data/minecraft/tags/function/tick.json", JSON.stringify({ values: ["hidden_name:every_tick"] }));
    write("data/hidden_name/function/every_tick.mcfunction", [
      "execute if blocks 43210 -58 43210 43210 -58 43210 43212 -58 43210 all run say hidden_text",
      "execute if blocks 4 -58 5 4 -58 5 4 -57 5 all run say hidden_text",
      "data get entity @e[type=minecraft:pig,limit=1,tag=hidden_tag] Pos",
    ].join("\n") + "\n");
    const input = join(work, "input"), out = join(work, "out");
    mkdirSync(input);
    writeWorldZip(join(work, "source"), join(input, "hidden_file.zip"));
    execFileSync(process.execPath, [join(repoRoot, "tools/smoke-corpus.ts"), "--input", input, "--out", out, "--ticks", "60", "--player"],
      { cwd: repoRoot, stdio: "inherit", timeout: 280_000 });
    const json = readFileSync(join(out, "report.json"), "utf8"), markdown = readFileSync(join(out, "report.md"), "utf8");
    const { works } = JSON.parse(json) as { works: { worlds: { bedrock: Observed; bedrockPlayer: Observed & { player: { spawned: boolean } } }[] }[] };
    const { bedrock, bedrockPlayer } = works[0]!.worlds[0]!;
    expect(bedrockPlayer.player.spawned).toBe(true);
    for (const run of [bedrock, bedrockPlayer]) {
      expect(run.observationCompleted).toBe(true);
      expect(run.stats.runTick.ticks).toBe(60);
      expect(run.stats.withCommit.ticks).toBe(60);
      expect(run.stats.withCommit.median).toBeGreaterThanOrEqual(run.stats.runTick.median);
    }
    const lines = Object.fromEntries(Object.entries(bedrock.failureReasons.tick.COMMAND_FAILED ?? {}).map(([reason, count]) => [reason, count.lines]));
    expect(lines).toEqual({ unloaded_position: 1, no_block_mapping: 1, no_entity: 1 });
    expect(markdown).toContain("（`other`）：失敗行 0 / 3（0.0%）");
    for (const text of [json, markdown]) expect(text).not.toMatch(/hidden_|43210|minecraft:|no Java block mapping|not loaded/);
  } finally { rmSync(work, { recursive: true, force: true }); }
});
