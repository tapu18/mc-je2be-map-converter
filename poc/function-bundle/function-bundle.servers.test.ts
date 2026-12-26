// #1631: lines given to Bedrock one by one, against one `.mcfunction` of the same lines.
// JE2BE_BUNDLE_OUTPUT=<file> records the times of one run; README.md tells how.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it } from "vitest";
import { BedrockServer, JavaServer, jsonLines, paths } from "@je2be/bridge";
import { loadBlockDefaults, MIN_ENGINE_VERSION, SCRIPT_API_VERSION } from "@je2be/converter";
import { CommandParser, MappingLookup, nativeCommandLines, rewriteNativeCommand, type CommandTreeNode } from "@je2be/core";
import { blockBurstMap } from "../../packages/bridge/src/block-burst/block-burst.ts";
import { functionName, kinds, lines, semantics, sizes } from "./lines.ts";

const here = dirname(fileURLToPath(import.meta.url));
const recorded = JSON.parse(readFileSync(join(here, "results.semantics.json"), "utf8")) as { bedrock: unknown; java: unknown };
const output = process.env.JE2BE_BUNDLE_OUTPUT;
type Reply = { case?: string; ms?: Record<string, number[]>; counts?: Record<string, number>; same?: boolean; turned?: boolean; state?: string; done?: string; error?: string; semantics?: unknown };
let bds: BedrockServer, pack: string;

/** The turning room of #1511 as the converter writes it for Bedrock, without what the runtime does around each line. */
function burst(): { setup: string[]; lines: string[] } {
  const ctx = {
    parser: new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, { textFormat: "snbt" }),
    blockDefaults: loadBlockDefaults(paths.blocksReport), mappings: new MappingLookup(JSON.parse(readFileSync(paths.mappings, "utf8"))),
  };
  const bedrock = (source: string) => {
    const result = rewriteNativeCommand(source, ctx);
    if (!("command" in result)) throw Error(`${source}: ${JSON.stringify(result)}`);
    return nativeCommandLines(result.command);
  };
  const { setup, sections: [section] } = blockBurstMap(1), blocks = (line: string) => /^(?:fill|clone|setblock) /.test(line);
  return { setup: setup!.filter(blocks).flatMap(bedrock), lines: section!.datapack!.functions!["bb:rotate"]!.filter(blocks).flatMap(bedrock) };
}

beforeAll(async () => {
  pack = mkdtempSync(join(tmpdir(), "je2be-function-bundle-"));
  mkdirSync(join(pack, "functions/bundle"), { recursive: true });
  const version = [1, 0, 0];
  writeFileSync(join(pack, "manifest.json"), JSON.stringify({
    format_version: 2, header: { name: "Function bundle probe", description: "#1631", uuid: randomUUID(), version, min_engine_version: MIN_ENGINE_VERSION },
    modules: [{ type: "data", uuid: randomUUID(), version }, { type: "script", language: "javascript", entry: "scripts/main.js", uuid: randomUUID(), version }],
    dependencies: [{ module_name: "@minecraft/server", version: SCRIPT_API_VERSION }],
  }));
  const write = (name: string, body: string[]) => writeFileSync(join(pack, `functions/${name}.mcfunction`), body.join("\n") + "\n");
  for (const [name, body] of Object.entries(semantics)) write(name, body);
  for (const kind of kinds) for (const size of sizes) for (const variant of [0, 1] as const) write(functionName(kind, size, variant), lines(kind, size, variant));
  const room = burst();
  write("bundle/burst", room.lines);
  await build({ entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", define: { BURST: JSON.stringify(room) }, external: ["@minecraft/*"] });
  bds = await BedrockServer.start({ behaviorPacks: [pack] });
}, 180_000);
afterAll(async () => {
  await bds?.stop();
  if (pack) rmSync(pack, { recursive: true, force: true });
});

async function ask(event: string, message: string, last: (reply: Reply) => boolean): Promise<Reply[]> {
  const from = bds.log.length;
  bds.console(`scriptevent bundle:${event} ${message}`);
  const replies = () => jsonLines<Reply>(bds.log, "BUNDLE", from);
  await bds.waitForLog(() => replies().some(reply => reply.error || last(reply)), 150_000, event);
  expect(replies().filter(reply => reply.error)).toEqual([]);
  return replies();
}

it("runs a function inside the call, in order, past lines that fail", async () => {
  const [reply] = await ask("semantics", "x", reply => !!reply.semantics);
  if (process.env.JE2BE_BUNDLE_SEMANTICS) console.log(JSON.stringify(reply!.semantics, null, 1));
  expect(reply!.semantics).toEqual(recorded.bedrock);
}, 160_000);

it("leaves the same world as the same lines one by one", async () => {
  const load = loadavg()[0]!, replies = (await ask("measure", output ? "7" : "1", reply => reply.done === "measure")).filter(reply => reply.case);
  expect(replies).toHaveLength(kinds.length * sizes.length + 3);
  for (const { case: name, same, turned = true, counts } of replies) {
    expect.soft({ same, turned }, name).toEqual({ same: true, turned: true });
    if (counts) expect.soft(counts.eachCount, name).toBe(Number(name!.split(" ")[1]));
  }
  if (output) writeFileSync(output, JSON.stringify({ load, cases: replies }) + "\n");
}, 160_000);

it("records what Java does with the same functions", async () => {
  const datapack = mkdtempSync(join(tmpdir(), "je2be-function-bundle-java-"));
  let java: JavaServer | undefined;
  try {
    mkdirSync(join(datapack, "data/bundle/function"), { recursive: true });
    writeFileSync(join(datapack, "pack.mcmeta"), JSON.stringify({ pack: { description: "#1631", min_format: 121, max_format: 121 } }));
    for (const name of ["order", "order_inner", "failing"]) {
      writeFileSync(join(datapack, `data/bundle/function/${name}.mcfunction`), semantics[name]!.join("\n").replaceAll("function ", "function bundle:") + "\n");
    }
    java = await JavaServer.start({ datapacks: [datapack] });
    await java.exec("scoreboard objectives add p dummy");
    await java.exec("scoreboard players set #ten p 10");
    const seen: Record<string, number | undefined> = {};
    for (const name of ["order", "failing"]) {
      await java.exec("scoreboard players set #v p 0");
      await java.exec(`function bundle:${name}`);
      seen[name] = Number(/has (-?\d+)/.exec(await java.exec("scoreboard players get #v p"))?.[1]);
    }
    expect(seen).toEqual(recorded.java);
  } finally {
    await java?.stop();
    rmSync(datapack, { recursive: true, force: true });
  }
}, 180_000);
