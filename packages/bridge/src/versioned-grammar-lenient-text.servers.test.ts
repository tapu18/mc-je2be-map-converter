import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { child, readNbt, readSnbtValue, StringReader, type NbtTag } from "@je2be/core";
import { setupJavaGrammar, testableJavaSources } from "@je2be/converter";
import { JavaServer } from "./java.ts";
import { lenientTexts } from "./lenient-text-1-20/cases.ts";

/**
 * How Java around 1.20.3 reads JSON texts (#1667). Java writes the text back in its own form, which shows what it read.
 * `argument` is an objective's display name, `name` the string in an entity's CustomName; null is a text it does not read.
 */
type Reading = { argument: string | null; name: string | null };
const file = join(import.meta.dirname, "lenient-text-1-20/java.json");

async function read(version: string): Promise<Record<string, Reading>> {
  const grammar = await setupJavaGrammar(testableJavaSources().find(source => source.version === version)!);
  const java = await JavaServer.start({ runtime: { java: grammar.java, serverDirectory: grammar.serverDirectory } });
  try {
    const names: (string | null)[] = [];
    for (const [index, text] of lenientTexts.entries()) {
      await java.exec(`scoreboard objectives add t${index} dummy ${text}`);
      await java.exec(`summon minecraft:marker 0 0 0 {Tags:["t${index}"],CustomName:${JSON.stringify(text)}}`);
      const answer = await java.exec(`data get entity @e[tag=t${index},limit=1] CustomName`);
      const value = / has the following entity data: (.*)$/s.exec(answer)?.[1];
      const name = value === undefined ? undefined : readSnbtValue(new StringReader(value));
      names.push(name?.type === "string" ? name.value : null);
    }
    await java.exec("save-all flush");
    const { tag } = readNbt(gunzipSync(readFileSync(join(java.worldDirectory, "data/scoreboard.dat"))), "java");
    const objectives = child(child(tag, "data"), "Objectives");
    const string = (one: NbtTag, key: string) => { const value = child(one, key); return value?.type === "string" ? value.value : undefined; };
    const titles = new Map(objectives?.type === "list" ? objectives.value.map(one => [string(one, "Name"), string(one, "DisplayName")]) : []);
    return Object.fromEntries(lenientTexts.map((text, index) => [text, { argument: titles.get(`t${index}`) ?? null, name: names[index]! }]));
  } finally { await java.stop(); }
}

it.each(["1.20.2", "1.20.4"])("records how Java %s reads JSON texts", async version => {
  const readings = await read(version);
  const recorded = (): Record<string, Record<string, Reading>> => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return {}; } };
  if (process.env.JE2BE_RECORD) writeFileSync(file, JSON.stringify({ ...recorded(), [version]: readings }, null, 1) + "\n");
  expect(readings).toEqual(recorded()[version]);
});
