import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { collectDatapacks, fixedJavaVersion, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { JavaServer } from "./java.ts";

/**
 * Which function directory and command grammar Java uses for a pack whose pack.mcmeta does not name
 * the world's version (#629): a wide min_format/max_format range and an old pack_format used together
 * with the world's own pack.
 */
const PACKS: Record<string, (format: { packFormat: number; packMinor: number }) => Record<string, unknown>> = {
  // The shape of a 26.3 map whose range covers several versions (#432).
  wide: () => ({ pack_format: 121, min_format: [107, 1], max_format: [999] }),
  // Formats of Java 1.13–1.14 and 1.19.x, as in packs bundled with 1.20.6 and 1.21 maps.
  old1: () => ({ pack_format: 1 }),
  old10: () => ({ pack_format: 10 }),
  // The world's own format: the control.
  own: ({ packFormat, packMinor }) => packFormat <= 81 ? { pack_format: packFormat } : { min_format: [packFormat, packMinor], max_format: [packFormat, packMinor] },
};
/**
 * Both directory names, each with a command valid in every measured version (`plain`), one valid since
 * 1.20.5 only (`components`, item components) and one valid before 1.20.5 only (`nbt`, item NBT).
 */
const FUNCTIONS: Record<string, string> = {
  plain: "data modify storage pf:out {pack}_{dir} set value 1",
  components: "give @a[tag=je2be_none] stone[minecraft:max_stack_size=2]",
  nbt: "give @a[tag=je2be_none] stone{a:1b}",
};

async function measure(java: JavaServer) {
  const loaded: Record<string, string[]> = {};
  for (const pack of Object.keys(PACKS)) {
    loaded[pack] = [];
    for (const dir of ["function", "functions"]) for (const name of Object.keys(FUNCTIONS)) {
      const output = await java.exec(`function ${pack}:${dir}/${name}`);
      if (!/Unknown function/.test(output)) loaded[pack].push(`${dir}/${name}`);
    }
  }
  const enabled = (await java.exec("datapack list enabled")).match(/\[file\/[a-z0-9]+[^\]]*\]/g)?.map(s => s.replace(/ \(.*$|\]$/, "").replace("[file/", "")).sort() ?? [];
  const log = java.log.join("\n");
  const failed = [...log.matchAll(/Failed to load function ([a-z0-9_:/]+)/g)].map(m => m[1]!).sort();
  // Java falls back to default metadata when it cannot read pack.mcmeta (#432); none of these packs may.
  const metadataErrors = java.log.filter(line => /Error reading pack metadata|incompatible/i.test(line)).length;
  return { enabled, loaded, failed, metadataErrors };
}

const golden = new URL("./pack-format-world-version.java.json", import.meta.url);

describe("packs whose pack.mcmeta does not name the world version (#629)", () => {
  for (const version of [fixedJavaVersion, "1.21", "1.20.6"]) {
    it(`loads with the world's directory and grammar on Java ${version}`, async () => {
      const source = javaGrammarSources().find((s) => s.version === version)!;
      const grammar = await setupJavaGrammar(source);
      const dir = mkdtempSync(join(tmpdir(), "je2be-pack-world-"));
      let java: JavaServer | undefined;
      let observed: Awaited<ReturnType<typeof measure>>;
      let converted: ReturnType<typeof collectDatapacks>;
      try {
        const datapacks = Object.entries(PACKS).map(([id, pack]) => {
          const root = join(dir, id);
          for (const directory of ["function", "functions"]) for (const [name, body] of Object.entries(FUNCTIONS)) {
            mkdirSync(join(root, "data", id, directory, directory), { recursive: true });
            writeFileSync(join(root, "data", id, directory, directory, `${name}.mcfunction`), body.replace("{pack}", id).replace("{dir}", directory) + "\n");
          }
          writeFileSync(join(root, "pack.mcmeta"), JSON.stringify({ pack: { description: id, ...pack(grammar) } }));
          return root;
        });
        java = await JavaServer.start({
          ...(version === fixedJavaVersion ? {} : { runtime: { java: grammar.java, serverDirectory: grammar.serverDirectory } }),
          datapacks, initialEnabledPacks: ["vanilla", ...Object.keys(PACKS).map(id => `file/${id}`)],
        });
        observed = await measure(java);
        await java.exec("save-all flush");
        converted = collectDatapacks(java.worldDirectory);
      } finally {
        await java?.stop();
        rmSync(dir, { recursive: true, force: true });
      }

      const all = JSON.parse((() => { try { return readFileSync(golden, "utf8"); } catch { return "{}"; } })()) as Record<string, unknown>;
      if (process.env.JE2BE_RECORD === "1") {
        all[version] = observed;
        writeFileSync(golden, JSON.stringify(all, null, 2) + "\n");
      }
      expect(observed).toEqual(all[version]);

      // The converter reads every pack with the world's grammar and ships exactly the functions Java loaded.
      for (const pack of Object.keys(PACKS)) {
        const shipped = converted.packs.find((p) => p.name === pack)!;
        expect(shipped.grammar, pack).toBe(version);
        expect(Object.keys(shipped.functions).map(id => id.replace(/^[^:]+:/, "")).sort(), pack).toEqual([...observed.loaded[pack]!].sort());
      }
    });
  }
});
