import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GEYSER_SOURCE } from "../packages/converter/src/geyser-source.ts";

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const notices = read("THIRD_PARTY_NOTICES.md");
const unique = (pattern: RegExp): string[] => [...new Set([...notices.matchAll(pattern)].map(match => match[1]!))];

describe("THIRD_PARTY_NOTICES.md (#670)", () => {
  it("names only the pinned Geyser revision", () => {
    expect(notices).toContain(`source revision is \`${GEYSER_SOURCE.revision}\``);
    expect(notices).toContain(`${GEYSER_SOURCE.repository}/blob/${GEYSER_SOURCE.revision}/LICENSE`);
    expect(unique(/\b([0-9a-f]{40})\b/g)).toEqual([GEYSER_SOURCE.revision]);
  });

  it("names only the pinned Chunker version", () => {
    const { chunker } = JSON.parse(read("tools/servers.json")) as { chunker: { version: string } };
    expect(unique(/\[Chunker\]\([^)]*\) (\S+)/g)).toEqual([chunker.version]);
    expect(unique(/HiveGamesOSS\/Chunker\/(?:releases\/tag|blob)\/([^/)]+)/g)).toEqual([chunker.version]);
  });

  it("lists every direct runtime dependency of the converter with its copyright notice", () => {
    const { dependencies } = JSON.parse(read("packages/converter/package.json")) as { dependencies: Record<string, string> };
    const listed = unique(/^\| `([^`]+)` \|/gm);
    expect(listed.sort()).toEqual(Object.keys(dependencies).filter(name => !name.startsWith("@je2be/")).sort());
    for (const name of listed) {
      const { license } = JSON.parse(read(`node_modules/${name}/package.json`)) as { license: string };
      const copyright = /^Copyright .+$/m.exec(read(`node_modules/${name}/LICENSE`))![0].trim();
      expect(notices).toContain(`| \`${name}\` | ${license} | ${copyright} |`);
    }
  });
});
