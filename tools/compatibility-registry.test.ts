import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CommandParser, MappingLookup, type CommandTreeNode, type RewriteContext } from "@je2be/core";
import type { Row } from "./compatibility-inventory.ts";
import {
  findConfidenceDrops,
  formatConfidenceDropError,
  readServerVersions,
  REGISTRY_EVIDENCE_TESTS,
  registryVerdict,
  verifyRegistryEvidenceTests,
} from "./compatibility-registry.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

function makeContext(): RewriteContext {
  const tree: CommandTreeNode = {
    type: "root",
    children: {
      execute: {
        type: "literal",
        children: {
          if: {
            type: "literal",
            children: {
              entity: {
                type: "literal",
                children: {
                  entities: { type: "argument", parser: "minecraft:entity", executable: true },
                },
              },
            },
          },
        },
      },
      effect: {
        type: "literal",
        children: {
          give: {
            type: "literal",
            children: {
              targets: {
                type: "argument",
                parser: "minecraft:entity",
                children: {
                  effect: {
                    type: "argument",
                    parser: "minecraft:resource",
                    properties: { registry: "minecraft:mob_effect" },
                    children: {
                      seconds: { type: "argument", parser: "brigadier:integer", executable: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  };
  const mappings = new MappingLookup({
    schemaVersion: 1,
    source: {
      repository: "https://github.com/GeyserMC/mappings",
      revision: "test-revision",
      javaVersion: "26.3",
      bedrockVersion: "1.26.60",
      sha256: {},
    },
    blocks: [],
    items: [],
    sounds: { "minecraft:entity.experience_orb.pickup": "random.orb" },
    particles: { "minecraft:flame": "minecraft:basic_flame_particle" },
  });
  return {
    parser: new CommandParser(tree, { textFormat: "snbt" }),
    mappings,
    blockDefaults: () => undefined,
  };
}

describe("compatibility ledger registry evidence (#585)", () => {
  it("contains no hardcoded BDS version or Geyser revision in ledger generator sources", () => {
    for (const file of ["tools/compatibility-ledger.ts", "tools/compatibility-registry.ts"]) {
      const source = readFileSync(join(root, file), "utf8");
      expect(source, `${file} must not hardcode a BDS version`).not.toMatch(/\b1\.\d+\.\d+\.\d+\b/);
      expect(source, `${file} must not hardcode a 40-char git revision`).not.toMatch(/\b[0-9a-f]{40}\b/);
    }
  });

  it("verifies that the backing real-server test files exist and retain expected checks", () => {
    expect(() => verifyRegistryEvidenceTests(root)).not.toThrow();
    const dir = mkdtempSync(join(tmpdir(), "ledger-reg-tests-"));
    try {
      const ref = { path: "demo.servers.test.ts", marker: "checks expected IDs" };
      expect(() => verifyRegistryEvidenceTests(dir, [ref])).toThrow("does not exist");
      writeFileSync(join(dir, ref.path), `it("something else", () => {});`);
      expect(() => verifyRegistryEvidenceTests(dir, [ref])).toThrow("no longer contains");
      writeFileSync(join(dir, ref.path), `it("checks expected IDs", () => {});`);
      expect(() => verifyRegistryEvidenceTests(dir, [ref])).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps measured confidence when only the BDS version in servers.json changes", () => {
    const dir = mkdtempSync(join(tmpdir(), "ledger-bds-bump-"));
    try {
      const original = readServerVersions(join(root, "tools/servers.json"));
      const bumpedFile = join(dir, "servers.json");
      writeFileSync(bumpedFile, JSON.stringify({ ...original, bedrock: { ...original.bedrock, version: "1.26.70.1" } }));
      const bumped = readServerVersions(bumpedFile);
      const context = makeContext();
      const versions = { java: bumped.java.version, bedrock: bumped.bedrock.version };

      const sound = registryVerdict("sound", "minecraft:entity.experience_orb.pickup", context, versions);
      expect(sound.evidence.confidence).toBe("measured");
      expect(sound.evidence.source).toBe(REGISTRY_EVIDENCE_TESTS.soundParticles.path);
      expect(sound.evidence.scope).toContain("BDS 1.26.70.1");

      const unmappedSound = registryVerdict("sound", "minecraft:unmapped.sound", context, versions);
      expect(unmappedSound.evidence.confidence).toBe("unconfirmed");

      const particle = registryVerdict("particle", "minecraft:flame", context, versions);
      expect(particle.evidence.confidence).toBe("measured");
      expect(particle.evidence.source).toBe(REGISTRY_EVIDENCE_TESTS.soundParticles.path);
      expect(particle.evidence.scope).toContain("BDS 1.26.70.1");

      const supportedEntity = registryVerdict("entity", "minecraft:pig", context, versions);
      expect(supportedEntity.evidence.confidence).toBe("measured");
      expect(supportedEntity.evidence.source).toBe(REGISTRY_EVIDENCE_TESTS.rewrite.path);
      expect(supportedEntity.evidence.scope).toContain("BDS 1.26.70.1");

      const rejectedEntity = registryVerdict("entity", "minecraft:oak_boat", context, versions);
      expect(rejectedEntity.method).toBe("uninvestigated");
      expect(rejectedEntity.evidence.confidence).toBe("measured");
      expect(rejectedEntity.evidence.source).toBe(REGISTRY_EVIDENCE_TESTS.rewrite.path);
      expect(rejectedEntity.evidence.scope).toContain("BDS 1.26.70.1");

      const customEntity = registryVerdict("entity", "minecraft:marker", context, versions);
      expect(customEntity.method).toBe("asset");
      expect(customEntity.evidence.confidence).toBe("measured");
      expect(customEntity.evidence.source).toBe(REGISTRY_EVIDENCE_TESTS.marker.path);

      const supportedEffect = registryVerdict("effect", "minecraft:speed", context, versions);
      expect(supportedEffect.evidence.confidence).toBe("measured");
      expect(supportedEffect.evidence.scope).toContain("BDS 1.26.70.1");

      const rejectedEffect = registryVerdict("effect", "minecraft:glowing", context, versions);
      expect(rejectedEffect.evidence.confidence).toBe("measured");
      expect(rejectedEffect.evidence.scope).toContain("BDS 1.26.70.1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("regenerates the full ledger with a bumped BDS version without dropping measured confidence", () => {
    const servers = readServerVersions(join(root, "tools/servers.json"));
    const java = servers.java.version;
    const required = [
      join(root, "servers", `reports-${java}`, "reports", "commands.json"),
      join(root, "servers/mappings/mappings.json"),
      join(root, "servers", `java-${java}`, "versions", java, `server-${java}.jar`),
    ];
    if (required.some(file => !existsSync(file))) return; // CI check job runs without server resources.

    const dir = mkdtempSync(join(tmpdir(), "ledger-cli-bds-bump-"));
    try {
      const bumpedServers = join(dir, "servers.json");
      const outDir = join(dir, "out");
      mkdirSync(outDir, { recursive: true });
      writeFileSync(bumpedServers, JSON.stringify({ ...servers, bedrock: { ...servers.bedrock, version: "1.26.70.1" } }));
      execFileSync("node", [
        join(root, "tools/compatibility-ledger.ts"),
        "--out", outDir,
        "--servers", bumpedServers,
        "--previous", join(root, "docs/compatibility.jsonl"),
      ], { cwd: root, encoding: "utf8" });

      const diff = JSON.parse(readFileSync(join(outDir, "compatibility-diff.json"), "utf8")) as { confidenceDrops: unknown[] };
      expect(diff.confidenceDrops).toEqual([]);

      const rows = readFileSync(join(outDir, "compatibility.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as Row);
      const measured = (family: Row["family"]) => rows.filter(r => r.family === family && r.evidence.confidence === "measured");
      expect(measured("sound").length).toBeGreaterThanOrEqual(1917);
      expect(measured("entity").length).toBeGreaterThanOrEqual(156);
      expect(measured("particle").length).toBeGreaterThanOrEqual(92);
      expect(measured("sound").every(r => r.evidence.scope.includes("BDS 1.26.70.1"))).toBe(true);
      expect(measured("entity").every(r => r.evidence.scope.includes("BDS 1.26.70.1"))).toBe(true);
      expect(measured("particle").every(r => r.evidence.scope.includes("BDS 1.26.70.1"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000); // Regenerates the whole ledger in a child process: 2.5–7.8 s on CI, above the default 5 s (#781).

  it("detects confidence drops from measured and formats a readable error", () => {
    const row = (id: string, confidence: Row["evidence"]["confidence"], scope = "test"): Row => ({
      family: "sound",
      id,
      javaSource: "registries.json#minecraft:sound_event",
      method: "approximation",
      implementation: "partial",
      loss: ["sound category"],
      issue: 90,
      evidence: { confidence, source: "test", scope },
      frequency: null,
    });
    const before = [row("minecraft:a", "measured", "BDS 1.26.66.1"), row("minecraft:b", "measured"), row("minecraft:c", "unconfirmed")];
    const after = [row("minecraft:a", "measured", "BDS 1.26.70.1"), row("minecraft:b", "unconfirmed"), row("minecraft:c", "measured")];
    const drops = findConfidenceDrops(before, after);
    expect(drops).toEqual([{
      key: "sound:minecraft:b",
      family: "sound",
      before: "measured",
      after: "unconfirmed",
      beforeSource: "test",
      afterSource: "test",
    }]);
    expect(formatConfidenceDropError(drops)).toContain("downgraded 1 measured row(s) [sound=1]");
    expect(formatConfidenceDropError(drops)).toContain("sound:minecraft:b (measured -> unconfirmed)");
  });
});
