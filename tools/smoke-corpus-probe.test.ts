import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { installProbe } from "./smoke-corpus-probe.ts";

it("counts failures by private path alias, phase and code until the requested tick", () => {
  const work = mkdtempSync(join(tmpdir(), "smoke-probe-test-"));
  try {
    const scripts = join(work, "behavior_packs", "je2be_init", "scripts");
    mkdirSync(scripts, {recursive: true});
    writeFileSync(join(scripts, "main.js"), "// runtime");
    const manifest = join(scripts, "..", "manifest.json");
    writeFileSync(manifest, JSON.stringify({modules: [{type: "script", entry: "scripts/main.js"}]}));
    const marker = installProbe(work, 2);
    expect(readFileSync(join(scripts, "main.js"), "utf8")).toBe("// runtime");
    expect(JSON.parse(readFileSync(manifest, "utf8")).modules[0].entry).toBe("scripts/probe/smoke-corpus.entry.js");
    const source = readFileSync(join(scripts, "probe", "smoke-corpus.js"), "utf8")
      // The bundle can rename an import that several modules share.
      .replace(/^import \* as (\w+) from .*;$/gm, "const $1 = globalThis;")
      .replace(/^import (\{.*\}) from .*;$/gm, (_, names: string) => `const ${names.replaceAll(" as ", ": ")} = globalThis;`);
    const logs: string[] = [];
    let interval: (() => void) | undefined;
    const probeHooks: {smoke?: {
      phase: (phase: string) => void;
      functions: (names: string[]) => void;
      functionFailure: (id: string, line: number, code: string, error: string) => void;
      functionStarted: (id: string) => void;
      charged: (branches: number) => void;
      tickTag: () => void;
      repeat: () => void;
    }; tick?: {runStart: () => void; runEnd: () => void; committed: () => void}} = {};
    let now = 0, currentTick = 100;
    // Host operations: a container read of 5 ms and a tag-hinted enumeration of 2 ms, called from example:a.
    const host = {
      readBlockNbt: (_dimension: string, _position: number[]) => { now += 5; return undefined; },
      entities: (_hint?: {tags: string[]; playersOnly: boolean}) => { now += 2; return []; },
    };
    class RuntimeSession {
      recordScoreTick() {} syncScores() {} runQueuedChains() {} executeNativeNow() {} executeWritable() {}
      execute() { host.readBlockNbt("minecraft:overworld", [1, 2, 3]); host.readBlockNbt("minecraft:overworld", [1, 2, 3]); host.entities({tags: ["t"], playersOnly: false}); }
    }
    const context = {
      probeHooks,
      console: {warn: (message: string) => logs.push(message.replace(marker, ""))},
      system: {runInterval: (callback: () => void) => { interval = callback; return 1; }, clearRun: () => { interval = undefined; }, get currentTick() { return currentTick; }},
      world: {getAbsoluteTime: () => 57},
      Date: {now: () => now},
      entities: [], session: {state: {host, executing: {function: "example:a", line: 1}, advancements: {definitions: new Map(), progress: new Map()}}}, dispatchEntityInteraction: () => {}, RuntimeSession,
    };
    runInNewContext(source, context);
    const smoke = probeHooks.smoke!;
    smoke.phase("startup");
    smoke.functions(["example:z", "example:a"]);
    smoke.phase("load");
    smoke.functionStarted("example:z");
    smoke.functionFailure("example:z", 4, "UNSUPPORTED", "unsupported entity NBT: secret:tag");
    smoke.phase("tick");
    for (let i = 0; i < 2; i++) {
      probeHooks.tick!.runStart();
      new RuntimeSession().execute();
      now += 18 + i * 40;
      currentTick++;
      probeHooks.tick!.runEnd();
      now += 5;
      probeHooks.tick!.committed();
      smoke.functionStarted("example:a");
      smoke.charged(3 + i);
      smoke.tickTag();
      smoke.repeat();
      smoke.functionFailure("example:a", 1, "NO_BE_COMMAND", "no BE command for this line");
      smoke.functionFailure("example:a", 0, "FUNCTION_PREPARATION", "missing macro argument 'secret'");
      // The same line with two reasons is one failed line, but one line of each reason.
      smoke.functionFailure("example:a", 3, "COMMAND_FAILED", i ? "block position not loaded" : "no Java block mapping for secret:block {}");
      interval?.();
    }
    smoke.functionFailure("example:a", 2, "COMMAND_FAILED", "nothing changed");
    expect(interval).toBeUndefined();
    expect(logs).toEqual([
      "startup", "load", "tick", "repeat",
      "line load 2 UNSUPPORTED 1 1", "line tick 1 NO_BE_COMMAND 2 1",
      "line tick 1 FUNCTION_PREPARATION 2 0", "line tick 1 COMMAND_FAILED 2 1",
      "reason load UNSUPPORTED unsupported 1 1", "reason tick NO_BE_COMMAND no_be_command 2 1",
      "reason tick FUNCTION_PREPARATION macro_arguments 2 0",
      "reason tick COMMAND_FAILED no_block_mapping 1 1", "reason tick COMMAND_FAILED unloaded_position 1 1",
      "stats " + JSON.stringify({functions: 2, started: {startup: 0, load: 1, tick: 2}, advancements: {defined: 0, completed: 0},
        runTick: {ticks: 2, median: 30, p95: 70, max: 70, over50: 1}, withCommit: {ticks: 2, median: 35, p95: 75, max: 75, over50: 1}, maxBranches: 4, window: {ms: 110, ticks: 2},
        stages: {"execute>host:readBlockNbt": [20, 4], "execute>host:entities": [4, 2], "execute": [24, 2]},
        hostByFunction: {"fn-1 readBlockNbt": [20, 4], "fn-1 entities[tags]": [4, 2]}, blockNbtBlocks: {sum: 2, max: 1}}),
      "done 2 1 57",
    ]);
  } finally {
    rmSync(work, {recursive: true, force: true});
  }
});
