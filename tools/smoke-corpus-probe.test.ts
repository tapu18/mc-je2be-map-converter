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
    writeFileSync(join(scripts, "main.js"), "");
    const marker = installProbe(work, 2);
    const source = readFileSync(join(scripts, "corpus-probe.js"), "utf8").replace(/^import .*;$/m, "");
    const logs: string[] = [];
    let interval: (() => void) | undefined;
    const context = {
      console: {warn: (message: string) => logs.push(message.replace(marker, ""))},
      system: {runInterval: (callback: () => void) => { interval = callback; return 1; }, clearRun: () => { interval = undefined; }},
      world: {getAbsoluteTime: () => 57},
    };
    runInNewContext(source, context);
    const {je2beSmoke: smoke} = context as typeof context & {je2beSmoke: {
      phase: (phase: string) => void;
      functions: (names: string[]) => void;
      functionFailure: (id: string, line: number, error: string) => void;
      tickTag: () => void;
      repeat: () => void;
    }};
    smoke.phase("startup");
    smoke.functions(["example:z", "example:a"]);
    smoke.phase("load");
    smoke.functionFailure("example:z", 4, "unsupported private detail");
    smoke.phase("tick");
    for (let i = 0; i < 2; i++) {
      smoke.tickTag();
      smoke.repeat();
      smoke.functionFailure("example:a", 1, "no BE command for this line: private command");
      smoke.functionFailure("example:a", 0, "private macro argument");
      interval?.();
    }
    smoke.functionFailure("example:a", 2, "unexpected late failure");
    expect(interval).toBeUndefined();
    expect(logs).toEqual([
      "startup", "load", "tick", "repeat",
      "line load 2 UNSUPPORTED 1 1", "line tick 1 NO_BE_COMMAND 2 1",
      "line tick 1 FUNCTION_PREPARATION 2 0", "done 2 1 57",
    ]);
  } finally {
    rmSync(work, {recursive: true, force: true});
  }
});
