import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { JavaServer } from "@je2be/bridge";
import { versionCases, versionSetup } from "../../bridge/src/scenario/runtime-host/text-nbt.ts";

// The text a text display stores is resolved by the same Java code as tellraw, so RCON alone can record old releases.
it("records the text of nbt components in each Java format (#840)", async () => {
  const golden = new URL("./text-nbt-versions.java.json", import.meta.url);
  const recorded: Record<string, unknown> = {};
  for (const version of ["1.20.6", "1.21.4", "1.21.11", "26.1"]) {
    const grammar = await setupJavaGrammar(javaGrammarSources().find(source => source.version === version)!);
    const json = grammar.textFormat === "json";
    const java = await JavaServer.start({runtime: {java: grammar.java, serverDirectory: grammar.serverDirectory}});
    try {
      await java.exec("forceload add 0 0");
      for (const [key, value] of Object.entries(versionSetup)) expect(await java.exec(`data modify storage probe:text ${key} set value ${value}`), key).toContain("Modified");
      await java.exec("data modify storage probe:result r set value {}");
      await java.exec('summon text_display 1 80 1 {Tags:["probe"]}');
      for (const [key, text] of Object.entries(versionCases)) {
        const merge = (component: unknown) => java.exec(`data merge entity @e[tag=probe,limit=1] {text:${json ? `'${JSON.stringify(component)}'` : JSON.stringify(component)}}`);
        await merge("unset");
        expect(await merge(text), key).toContain("Modified");
        await java.exec(`data modify storage probe:result r.${key} set from entity @e[tag=probe,limit=1] text`);
      }
      const texts = ((await java.dump({storage: true})).storage!["probe:result"] as {r: Record<string, unknown>}).r;
      recorded[version] = Object.fromEntries(Object.keys(versionCases).map(key => [key, json ? JSON.parse(texts[key] as string) : texts[key]]));
    } finally { await java.stop(); }
  }
  if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, `{\n${Object.entries(recorded).map(([version, cases]) =>
    `${JSON.stringify(version)}: {\n${Object.entries(cases as object).map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(",\n")}\n}`).join(",\n")}\n}\n`);
  expect(recorded).toEqual(JSON.parse(readFileSync(golden, "utf8")));
}, 280_000);
