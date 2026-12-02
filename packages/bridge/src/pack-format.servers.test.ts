import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { JavaServer } from "./java.ts";

it("loads integer and singleton bounds without metadata fallback", async () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-pack-format-"));
  const cases = [
    { id: "integer", pack: { min_format: [107, 1], max_format: 107 } },
    { id: "singleton", pack: { pack_format: 121, min_format: [107, 1], max_format: [999] } },
    { id: "singleton_same", pack: { min_format: [107, 1], max_format: [107] } },
    { id: "explicit", pack: { min_format: [107, 1], max_format: [107, 0] } },
    { id: "integer_limit", pack: { min_format: [107, 2147483647], max_format: 107 } },
    { id: "singleton_limit", pack: { min_format: [107, 2147483647], max_format: [107] } },
    { id: "bad_major", pack: { min_format: 108, max_format: 107 } },
    { id: "lower_singleton", pack: { min_format: [121], max_format: [121, 0] } },
  ];
  let java: JavaServer | undefined;
  try {
    const datapacks = cases.map(({ id, pack }) => {
      const root = join(dir, id);
      mkdirSync(join(root, "data", "probe", "function"), { recursive: true });
      writeFileSync(join(root, "pack.mcmeta"), JSON.stringify({ pack: { description: id, ...pack } }));
      writeFileSync(join(root, "data", "probe", "function", `${id}.mcfunction`), `data modify storage probe:result ${id} set value 1\n`);
      return root;
    });
    java = await JavaServer.start({ datapacks });
    for (const { id } of cases) {
      const result = await java.exec(`function probe:${id}`);
      expect(result, java.log.join("\n")).toContain(`Running function probe:${id}`);
      expect(await java.exec(`data get storage probe:result ${id}`)).toContain("1");
    }
    expect(java.log.join("\n")).toContain("Pack min_format (107.1) is greater than max_format (107.0)");
    const log = java.log.join("\n");
    expect(log).toContain("Pack min_format (108.0) is greater than max_format (107.*)");
    // Only the two deliberately reversed ranges may fall back. A runnable function
    // alone would miss metadata errors because Java still loads the fallback pack.
    expect(java.log.filter(line => line.includes("Error reading pack metadata"))).toHaveLength(2);
  } finally {
    await java?.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
