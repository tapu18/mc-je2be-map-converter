import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { fixedJavaVersion, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { repoRoot } from "./paths.ts";
import { javaButton } from "./playtest.ts";
import type { ActionResult } from "./probe-contract.ts";
import { loadScenarioDatapack, startScenarioJava } from "./scenario/datapack.ts";
import { javaAction } from "./scenario/run.ts";
import type { ScenarioDatapack, Vec3 } from "./scenario/types.ts";

interface World { name: string; ok: boolean; bedrockActions?: { player: { actions: (ActionResult & { slowTicks: number; stopReason?: string })[] } } }

/**
 * A made-up world that runs well until someone presses a button, whose function needs far more time than a tick may
 * take (#1520): `handoff:worlds` passes it without operations, and not with them. The first button also solves the
 * world's riddle, gives a tool and places a block, which the later operations judge, hold and break (#1595).
 */
it("handoff:worlds finds the button that stops the runtime only with the world's operations", async () => {
  await setupJavaGrammar(javaGrammarSources().find((source) => source.version === fixedJavaVersion)!);
  const work = mkdtempSync(join(tmpdir(), "je2be-handoff-actions-"));
  try {
    const good: Vec3 = [4, -59, 4], bad: Vec3 = [8, -59, 4];
    const datapack: ScenarioDatapack = { functions: {
      "demo:good": ["scoreboard players add pressed demo 1", "data modify storage demo: solved set value 2b", "setblock 6 -60 10 stone", "give @a iron_pickaxe"],
      "demo:bad": Array.from({ length: 150 }, () => "function demo:fills"),
      "demo:fills": Array.from({ length: 300 }, (_, i) => `fill 0 -40 0 31 -33 31 minecraft:${i % 2 ? "stone" : "dirt"}`),
    } };
    const java = await startScenarioJava(datapack);
    try {
      await java.exec("tick freeze");
      const log: string[] = [];
      for (const run of ["forceload add 0 0 31 31", "scoreboard objectives add demo dummy", "setworldspawn 6 -60 8"]) await javaAction(java, { run }, log);
      await loadScenarioDatapack(java, datapack, log);
      await javaAction(java, { commandBlocks: [good, bad].map((pos, i) => ({
        pos, kind: "impulse" as const, facing: "south" as const, alwaysActive: false, command: `function demo:${i ? "bad" : "good"}`,
      })) }, log);
      for (const [x, y, z] of [good, bad]) {
        await javaAction(java, { run: `setblock ${x} ${y} ${z + 1} ${javaButton({ label: "", pos: [x, y, z + 1], facing: "south" }, false)}` }, log);
      }
      await java.dump({});
      cpSync(java.worldDirectory, join(work, "world"), { recursive: true });
    } finally { await java.stop(); }

    const file = join(work, "actions.json"), out = join(work, "out");
    writeFileSync(file, JSON.stringify({ actions: [
      { do: "move", to: [6.5, -60, 7.5], land: true },
      { do: "press", at: [4, -59, 5], label: "good" },
      { do: "expect", storage: "demo:", key: "solved", value: 2 },
      { do: "hold", item: "minecraft:iron_pickaxe" },
      { do: "break", at: [6, -60, 10] },
      { do: "expect", at: [6, -60, 10], block: "minecraft:air" },
      { do: "jump" },
      { do: "expect", storage: "demo:", key: "solved", value: 3, ticks: 5 },
      { do: "move", to: [6.5, -55, 7.5], land: true },
      { do: "press", at: [8, -59, 5], label: "bad" },
      { do: "wait", ticks: 5 },
    ] }));
    const result = spawnSync(process.execPath, [join(repoRoot, "tools/handoff-worlds.ts"), "--maps-only", "--out", out, "--ticks", "60",
      "--map", `with=${join(work, "world")}`, "--map", `without=${join(work, "world")}`, "--actions", `with=${file}`],
      { cwd: repoRoot, stdio: "inherit", timeout: 500_000 });
    const { worlds } = JSON.parse(readFileSync(join(out, "handoff.json"), "utf8")) as { worlds: World[] };
    const markdown = readFileSync(join(out, "handoff.md"), "utf8");
    const actions = worlds[0]!.bedrockActions!.player.actions;
    console.log(JSON.stringify(actions));
    expect(worlds.map(({ name, ok }) => [name, ok])).toEqual([["with", false], ["without", true]]);
    expect(result.status).toBe(1);
    expect(actions.map(({ done, stopped }) => [done, stopped])).toEqual([
      ...Array.from({ length: 7 }, () => [true, false]), [false, false], [false, false], [true, true],
    ]);
    expect(actions[7]!.error).toContain("expected 3, found 2");
    expect(actions[8]!.error).toContain("does not stand there");
    expect(actions[9]!.stopReason).toContain("time budget exceeded");
    expect(actions[1]!.started).toBe(1);
    expect(actions[9]!.started).toBe(2);
    const summary = (name: string) => markdown.split("\n").find((line) => line.startsWith(`| ${name}.mcworld |`));
    expect(summary("with")).toMatch(/\| 10 \/ 11 件目で停止 \| 要確認 \|$/);
    expect(summary("without")).toMatch(/\| 操作は未確認 \| 通過 \|$/);
  } finally { rmSync(work, { recursive: true, force: true }); }
}, 600_000);
