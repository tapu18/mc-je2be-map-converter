import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { rewriteCommand, type RewriteContext } from "@je2be/core";
import { rowKey, unknown, type Family, type Row, type Verdict } from "./compatibility-inventory.ts";

export interface LedgerServerVersions {
  java: { version: string; dataVersion: number };
  bedrock: { version: string };
}

export interface EvidenceTestRef {
  readonly path: string;
  readonly marker: string;
}

export const REGISTRY_EVIDENCE_TESTS = {
  rewrite: {
    path: "packages/bridge/src/rewrite.servers.test.ts",
    marker: "checks vanilla entity and effect IDs against BDS",
  },
  marker: {
    path: "packages/runtime-host/src/marker.servers.test.ts",
    marker: "preserves marker NBT and identities",
  },
  soundParticles: {
    path: "packages/bridge/src/sound-particles.servers.test.ts",
    marker: "checks every distinct mapped ID",
  },
} as const satisfies Record<string, EvidenceTestRef>;

const particleLoss = ["particle options (including color where applicable)", "delta", "speed", "count", "force", "viewers"];
const customEntities = new Set(["marker", "interaction", "mannequin", "text_display", "item_display", "block_display"].map(id => "minecraft:" + id));

export function readServerVersions(file: string): LedgerServerVersions {
  return JSON.parse(readFileSync(file, "utf8")) as LedgerServerVersions;
}

/** Verify that the real-server tests backing registry evidence still exist and retain the expected checks. */
export function verifyRegistryEvidenceTests(
  root: string,
  tests: readonly EvidenceTestRef[] = Object.values(REGISTRY_EVIDENCE_TESTS),
): void {
  for (const { path, marker } of tests) {
    const file = join(root, path);
    if (!existsSync(file)) throw new Error(`Registry evidence test does not exist: ${path}`);
    if (!readFileSync(file, "utf8").includes(marker)) {
      throw new Error(`Registry evidence test ${path} no longer contains "${marker}"`);
    }
  }
}

export function registryVerdict(
  family: Family,
  id: string,
  context: RewriteContext,
  versions: { java: string; bedrock: string },
): Verdict {
  const versionTag = `Java ${versions.java} / BDS ${versions.bedrock}`;
  if (family === "particle" || family === "sound") {
    const target = family === "particle" ? context.mappings.particle(id) : context.mappings.sound(id);
    const loss = family === "particle" ? particleLoss : ["sound category"];
    if (!target) {
      const value = unknown("Geyser fixed command mapping", 90);
      value.evidence.scope = "No command mapping in the fixed table";
      value.loss = loss;
      return value;
    }
    return {
      method: "approximation", implementation: "partial", loss, issue: 90,
      evidence: {
        confidence: "measured",
        source: REGISTRY_EVIDENCE_TESTS.soundParticles.path,
        scope: `${versionTag}: Mapped command has BDS successCount 1; nonexistent IDs do too. Rendering/playback and equivalence unverified`,
      },
    };
  }
  if (family === "entity" && id === "minecraft:marker") {
    return {method: "asset", implementation: "partial", loss: null, issue: 500,
      evidence: {confidence: "measured", source: REGISTRY_EVIDENCE_TESTS.marker.path, scope: `${versionTag}: dedicated entity, typed data and UUID survive restart; client rendering unverified`}};
  }
  if (family === "entity" || family === "effect") {
    const probe = family === "entity" ? `execute if entity @e[type=${id}]` : `effect give @e[type=pig] ${id} 20`;
    const result = rewriteCommand(probe, context);
    const detail = family === "entity"
      ? "BDS selector accepts type; placement, NBT and behavior unverified"
      : "BDS command applies effect to pig; equivalence unverified";
    if (result.status === "rewritten" || result.status === "unchanged") {
      return {
        method: "rewrite", implementation: "partial", loss: null, issue: 72,
        evidence: { confidence: "measured", source: REGISTRY_EVIDENCE_TESTS.rewrite.path, scope: `${versionTag}: ${detail}` },
      };
    }
    if (family === "entity" && customEntities.has(id)) {
      return {
        method: "asset", implementation: "planned", loss: null, issue: null,
        evidence: { confidence: "estimated", source: "docs/design.md §5.8", scope: "Custom entity candidate; behavior and data migration unverified" },
      };
    }
    const value = unknown(REGISTRY_EVIDENCE_TESTS.rewrite.path, 72);
    value.evidence = {
      confidence: "measured",
      source: REGISTRY_EVIDENCE_TESTS.rewrite.path,
      scope: `${versionTag}: BDS rejects the same-name ID in the existing command probe; replacement uninvestigated`,
    };
    return value;
  }
  return unknown("Java registry");
}

export interface ConfidenceDrop {
  key: string;
  family: Family;
  before: Verdict["evidence"]["confidence"];
  after: Verdict["evidence"]["confidence"];
  beforeSource: string;
  afterSource: string;
}

export function findConfidenceDrops(previous: readonly Row[], current: readonly Row[]): ConfidenceDrop[] {
  const beforeByKey = new Map<string, Row>();
  for (const row of previous) beforeByKey.set(rowKey(row.family, row.id), row);
  const drops: ConfidenceDrop[] = [];
  for (const row of current) {
    const key = rowKey(row.family, row.id);
    const before = beforeByKey.get(key);
    if (!before) continue;
    if (before.evidence.confidence === "measured" && row.evidence.confidence !== "measured") {
      drops.push({
        key,
        family: row.family,
        before: before.evidence.confidence,
        after: row.evidence.confidence,
        beforeSource: before.evidence.source,
        afterSource: row.evidence.source,
      });
    }
  }
  return drops.sort((a, b) => a.key.localeCompare(b.key));
}

export function formatConfidenceDropError(drops: readonly ConfidenceDrop[]): string {
  const byFamily = new Map<string, number>();
  for (const drop of drops) byFamily.set(drop.family, (byFamily.get(drop.family) ?? 0) + 1);
  const breakdown = [...byFamily.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([f, n]) => `${f}=${n}`).join(", ");
  const sample = drops.slice(0, 5).map(d => `${d.key} (${d.before} -> ${d.after})`).join("; ");
  return `Compatibility ledger downgraded ${drops.length} measured row(s) [${breakdown}]. Examples: ${sample}. Inspect compatibility-diff.json or pass --allow-confidence-drop if intentional.`;
}
