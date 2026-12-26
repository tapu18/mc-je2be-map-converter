import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpus, loadavg, platform, release, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer } from "@je2be/bridge";
import { SCRIPT_API_VERSION } from "@je2be/converter";
import { bundle } from "./bundle.ts";
import { generateFunctions } from "./generate.ts";
import type { Mode } from "./runtime.ts";
import { convertFunctions, forms, functions } from "./workload.ts";

// JE2BE_GENERATED_OUTPUT があれば記録モード（record.ts）。なければ、短い時間で結果の一致と停止だけを確かめる。
const output = process.env.JE2BE_GENERATED_OUTPUT, MARK = "GENERATED ";
const modes: readonly Mode[] = ["interpreted", "generated", "closure"];

it("measures interpreted, generated and closure functions in BDS with equal effects", async () => {
  const root = mkdtempSync(join(tmpdir(), "je2be-generated-pack-"));
  let bds: BedrockServer | undefined;
  try {
    const {converted, mappings} = await convertFunctions(functions);
    expect(converted.report.diagnostics).toEqual([]);
    const generated = generateFunctions(converted.packs), scripts = join(root, "scripts");
    mkdirSync(scripts);
    const datapacks = JSON.stringify({schemaVersion: 1, packs: converted.packs});
    writeFileSync(join(scripts, "fixture.js"), `export const datapacks = ${datapacks};\nexport const nativeCommands = ${JSON.stringify(converted.nativeCommands)};\nexport const blockStates = ${JSON.stringify(mappings.blockReadMappings())};\n`);
    writeFileSync(join(scripts, "generated.js"), generated.code);
    const main = await bundle("probe.ts", ["./generated.js", "./fixture.js"]);
    writeFileSync(join(scripts, "main.js"), main);
    writeFileSync(join(root, "manifest.json"), JSON.stringify({format_version: 2, header: {name: "Generated functions probe", description: "#1519, #1594", uuid: "5a1f1519-7a0c-4c0e-9b1e-0d36d3f21a21", version: [1, 0, 0], min_engine_version: [1, 21, 0]},
      modules: [{type: "script", language: "javascript", uuid: "5a1f1519-7a0c-4c0e-9b1e-0d36d3f21a22", version: [1, 0, 0], entry: "scripts/main.js"}],
      dependencies: [{module_name: "@minecraft/server", version: SCRIPT_API_VERSION}, {module_name: "@minecraft/server-ui", version: "2.0.0"}]}));
    bds = await BedrockServer.start({behaviorPacks: [root]});
    const server = bds;
    let next = 1;
    const ask = async <T>(op: string, args: object = {}): Promise<T> => {
      const id = next++;
      server.console(`scriptevent je2be:generated ${JSON.stringify({id, op, ...args})}`);
      const line = await server.waitForLog(text => text.includes(`${MARK}{"id":${id},`), 120_000, `${op} ${JSON.stringify(args)}`);
      const result = JSON.parse(line.slice(line.indexOf(MARK) + MARK.length)) as T & {error?: string};
      if (result.error) throw Error(`${op} ${JSON.stringify(args)}: ${result.error}`);
      return result;
    };
    type Timed = {calls: number; ms: number; instructions: number; branches: number; us: number};
    const names = [...Object.keys(forms).map(name => `form/${name}`), "shape", "synthetic"];
    const ms = output ? 400 : 20, stub: Record<string, Record<string, Timed>> = {};
    for (const [index, name] of names.entries()) {
      stub[name] = {};
      // 順番の影響を偏らせない。
      for (let turn = 0; turn < modes.length; turn++) {
        const mode = modes[(index + turn) % modes.length]!;
        stub[name][mode] = await ask<Timed>("stub", {name, mode, ms, entities: name === "synthetic" ? 0 : 12});
      }
      const {interpreted} = stub[name];
      for (const mode of modes) expect([name, mode, stub[name][mode]!.instructions, stub[name][mode]!.branches]).toEqual([name, mode, interpreted!.instructions, interpreted!.branches]);
    }
    const first: Record<string, unknown> = {};
    for (const mode of modes) for (const name of ["synthetic", "shape"]) first[`${name} ${mode}`] = (await ask<{times: unknown}>("first", {name, mode, entities: 12, rounds: output ? 5 : 1})).times;

    type Stopped = Record<Mode, {ms: number; result: {success: boolean; error?: string; budget?: {limit: string}}}>;
    const stopped: Record<string, Stopped> = {};
    for (const [name, limit] of [["forever", "depth"], ["fan0", "instructions"], ["branches", "branches"]] as const) {
      const both = stopped[name] = await ask<Stopped>("stopped", {name, entities: 30});
      for (const mode of modes) expect([name, mode, both[mode].result.budget?.limit]).toEqual([name, mode, limit]);
    }
    // 深さの上限に近い入れ子も、ネイティブのスタックに収まる。
    const deepest: Record<string, Record<Mode, number>> = {};
    for (const name of ["deep", "deep_steps"]) deepest[name] = await ask<Record<Mode, number>>("deepest", {name});
    console.log(JSON.stringify(deepest));
    const deep: Record<string, Stopped> = {};
    for (const name of ["deep", "deep_steps"]) {
      const run = deep[name] = await ask<Stopped>("stopped", {name, entities: 1});
      for (const mode of modes) expect([name, mode, run[mode].result]).toEqual([name, mode, {success: true, result: 7}]);
    }

    type Session = {samples: Record<string, number[]>; instructions: Record<string, number[]>; scores: unknown; warnings: string[]; block: string};
    const session: Record<string, Session> = {};
    for (const [name, entities] of [["synthetic", 0], ["shape", 12]] as const) {
      const run = session[name] = await ask<Session>("session", {name, entities, ticks: output ? 60 : 3, warmup: output ? 10 : 1});
      for (const mode of modes) expect(run.instructions[mode]).toEqual(run.instructions.interpreted);
      expect(run.warnings.filter(line => /UNSUPPORTED|NO_BE_COMMAND|NATIVE_SYNTAX|FUNCTION_PREPARATION/.test(line))).toEqual([]);
    }
    const {evaluated} = await ask<{evaluated: string}>("eval");
    const errors = bds.log.filter(line => /\bERROR\].*\[Scripting\]|watchdog/i.test(line));
    expect(errors).toEqual([]);
    // クロージャを深さの上限まで入れ子にしたとき。スタックがあふれた後の BDS は落ちることがあるので、最後に、頼まれたときだけ流す。
    if (process.env.JE2BE_GENERATED_OVERFLOW) console.log(`nesting without a limit: ${JSON.stringify(await ask("deepest", {name: "deep_steps", limit: 1000}))}`);
    if (output) writeFileSync(output, JSON.stringify({
      date: new Date().toISOString(), load: loadavg(), revision: execFileSync("git", ["rev-parse", "HEAD"], {encoding: "utf8"}).trim(),
      environment: {bedrock: (JSON.parse(readFileSync(new URL("../../tools/servers.json", import.meta.url), "utf8")) as {bedrock: {version: string}}).bedrock.version, scriptApi: SCRIPT_API_VERSION, os: `${platform()} ${release()}`, cpu: cpus()[0]?.model, logicalCpus: cpus().length, memoryBytes: totalmem()},
      sha256: createHash("sha256").update(main).update(generated.code).digest("hex"), kinds: generated.kinds,
      bytes: {ir: JSON.stringify(converted.packs).length, generated: generated.code.length}, stub, first, stopped, deep, deepest, session, evaluated,
    }));
  } finally {
    await bds?.stop();
    rmSync(root, {recursive: true, force: true});
  }
}, 600_000);
