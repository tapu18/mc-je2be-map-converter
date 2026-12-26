import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer } from "@je2be/bridge";
import type { Datapacks } from "@je2be/core/host";
import { writeInitPack } from "../../packages/converter/src/init-pack-writer.ts";
import { syntheticDatapacks } from "../datapack-load-cost/fixture.ts";
import { bundle } from "./bundle.ts";
import { generateFunctions } from "./generate.ts";

// 読み込みの費用（#631 と同じ合成データパックと印の付け方）。
// ir：今の形。both：IR と生成コードの両方（この PoC の形）。code：生成した関数の IR を落とした形。
// closure：パックは今の形のままで、ランタイムがクロージャを組み立てる形（#1594）。最初の tick の後に、全関数の復元と組み立ても測る。
const output = process.env.JE2BE_GENERATED_LOAD_OUTPUT;
const variants = output ? ["ir", "both", "code", "closure"] as const : ["code", "closure"] as const;
const lines = output ? 10_000 : 200, rounds = output ? 3 : 1, MARK = "LOAD_COST ";
const mark = (name: string) => `console.warn(${JSON.stringify(MARK)} + JSON.stringify({mark: ${JSON.stringify(name)}, at: Date.now()}));\n`;

it("loads a pack of generated functions", async () => {
  const root = mkdtempSync(join(tmpdir(), "je2be-generated-load-"));
  try {
    const {converted} = await syntheticDatapacks(root, lines), generated = generateFunctions(converted.packs);
    const main = await bundle("main-entry.ts", ["./generated.js", "./data.js", "./datapacks.js", "./storage.js"]);
    const closureMain = await bundle("closure-entry.ts", ["./data.js", "./datapacks.js", "./storage.js"]);
    const refused = new Set(generated.refused.map(({id}) => id)), packs = Object.fromEntries(variants.map(variant => {
      const world = join(root, variant), data: Datapacks = {schemaVersion: 1, packs: variant !== "code" ? converted.packs
        : converted.packs.map(pack => ({...pack, functions: Object.fromEntries(Object.entries(pack.functions).map(([id, body]) => [id, refused.has(id) ? body : []]))}))};
      writeInitPack(world, {objectives: [{objective: "bench", scores: []}], datapacks: data, nativeCommands: converted.nativeCommands});
      const pack = join(world, "behavior_packs/je2be_init"), scripts = join(pack, "scripts"), manifestPath = join(pack, "manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {modules: {type: string; entry: string}[]};
      manifest.modules.find(({type}) => type === "script")!.entry = "scripts/probe.js";
      writeFileSync(manifestPath, JSON.stringify(manifest));
      const code = variant === "both" || variant === "code";
      if (code) writeFileSync(join(scripts, "generated.js"), generated.code);
      if (variant !== "ir") writeFileSync(join(scripts, "main.js"), code ? main : closureMain);
      for (const name of ["start", "datapacks", "generated"]) writeFileSync(join(scripts, `mark-${name}.js`), mark(name));
      writeFileSync(join(scripts, "probe.js"), `import "./mark-start.js";\nimport "./datapacks.js";\nimport "./mark-datapacks.js";\n${code ? `import "./generated.js";\n` : ""}import "./mark-generated.js";\nimport * as main from "./main.js";
import { world, system } from "@minecraft/server";
world.afterEvents.worldLoad.subscribe(() => {
  ${mark("worldLoad")}  const id = system.runInterval(() => {
    let ticks;
    try { ticks = world.scoreboard.getObjective("bench")?.getScore("#ticks"); } catch { return; }
    if (ticks >= 1) { system.clearRun(id); ${mark("firstTick").trim()}${variant === "closure" ? " prepare(\"decode\", () => prepare(\"assemble\"));" : ""} }
  }, 1);
  // 1 tick に 25 ms ずつ進める。終わってから 2 秒置いて、メモリを読めるようにする。
  const prepare = (what, then) => {
    const steps = main.prepareAll(what);
    let spent = 0;
    const id = system.runInterval(() => {
      const start = Date.now();
      let done = false;
      while (!done && Date.now() - start < 25) done = steps.next().done;
      spent += Date.now() - start;
      if (!done) return;
      system.clearRun(id);
      system.runTimeout(() => { console.warn(${JSON.stringify(MARK)} + JSON.stringify({mark: what, at: spent, kinds: main.assembledKinds()})); if (then) system.runTimeout(then, 20); }, 40);
    }, 1);
  };
});\n`);
      return [variant, {pack, bytes: Object.fromEntries(["datapacks.js", "generated.js"].map(file => { try { return [file, statSync(join(scripts, file)).size]; } catch { return [file, 0]; } }))}];
    }));
    const runs: Record<string, object[]> = Object.fromEntries(variants.map(variant => [variant, []]));
    for (let round = 0; round < rounds; round++) for (const variant of round % 2 ? [...variants].reverse() : variants) {
      const launched = Date.now(), bds = await BedrockServer.start({behaviorPacks: [packs[variant]!.pack], tickingArea: false});
      const rssAt = () => Number(/^VmRSS:\s+(\d+) kB/m.exec(readFileSync(`/proc/${bds.pid}/status`, "utf8"))![1]) * 1024;
      let rss: number, prepared: object = {};
      try {
        await bds.waitForLog(line => line.includes(`${MARK}{"mark":"firstTick"`), 60_000, "first runtime tick");
        rss = rssAt();
        if (variant === "closure") {
          await bds.waitForLog(line => line.includes(`${MARK}{"mark":"decode"`), 60_000, "decoded lines");
          const decodedRssBytes = rssAt();
          const line = await bds.waitForLog(line => line.includes(`${MARK}{"mark":"assemble"`), 60_000, "assembled closures");
          const {kinds} = JSON.parse(line.slice(line.indexOf(MARK) + MARK.length)) as {kinds: object};
          prepared = {decodedRssBytes, assembledRssBytes: rssAt(), kinds};
          expect(kinds).toEqual(generated.kinds);
        }
      } finally { await bds.stop(); }
      const at = Object.fromEntries(bds.log.filter(line => line.includes(MARK)).map(line => JSON.parse(line.slice(line.indexOf(MARK) + MARK.length)) as {mark: string; at: number}).map(({mark, at}) => [mark, at])) as Record<string, number>;
      expect(bds.log.filter(line => /\bERROR\].*\[Scripting\]|initialization failed|tick stopped/.test(line))).toEqual([]);
      if (variant !== "ir") expect(bds.log.some(line => line.includes("[generated-functions] entered"))).toBe(true);
      runs[variant]!.push({launchToStartMs: at.start! - launched, evaluateDatapacksMs: at.datapacks! - at.start!, evaluateGeneratedMs: at.generated! - at.datapacks!, worldLoadToFirstTickMs: at.firstTick! - at.worldLoad!,
        launchToFirstTickMs: at.firstTick! - launched, rssBytes: rss, memoryWarning: bds.log.some(line => /High memory usage/.test(line)),
        ...prepared, ...(at.assemble !== undefined && {decodeAllMs: at.decode!, assembleAllMs: at.assemble})});
    }
    if (output) writeFileSync(output, JSON.stringify({date: new Date().toISOString(), lines, kinds: generated.kinds, refused: generated.refused.length,
      variants: Object.fromEntries(variants.map(variant => [variant, {bytes: packs[variant]!.bytes, runs: runs[variant]}]))}, null, 1) + "\n");
  } finally { rmSync(root, {recursive: true, force: true}); }
}, 600_000);
