import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { axisConfig, canaryServerJobs, representativeTests, selectAxes, selectBedrockBeta, selectCarpet, type CanaryConfig, type CarpetRelease, type FabricMeta } from "./version-canary-select.ts";
import { estimateSeconds, setupSeconds } from "./server-test-plan.ts";
import { geyserSeriesMismatches } from "./version-series.ts";

it("selects a beta matching the BDS stable series, not a newer preview or another series", () => {
  const versions = ["2.9.0-beta.1.26.66-stable", "2.10.0-beta.1.26.66-stable", "2.11.0-beta.1.26.70-preview.1", "2.12.0-beta.1.26.70-stable"];
  expect(selectBedrockBeta(versions, "1.26.66.1", versions[2]!)).toBe(versions[1]);
  expect(selectBedrockBeta(versions, "1.26.66.1", versions[0]!)).toBe(versions[0]);
  expect(() => selectBedrockBeta(versions, "1.26.67.1", versions[2]!)).toThrow("no beta package");
});

describe("selectCarpet (#854)", () => {
  // 2026-12-14 に GitHub と Fabric meta から取得した応答の抜粋。
  const release = (tag: string, asset: string, digest: string | null = `sha256:${"a".repeat(64)}`): CarpetRelease => ({
    tag_name: tag, draft: false, prerelease: false,
    assets: [{ name: asset, browser_download_url: `https://github.com/gnembon/fabric-carpet/releases/download/${tag}/${encodeURIComponent(asset)}`, digest }],
  });
  const beta = release("v26.4-beta-7", "fabric-carpet-26.4-beta-7+v261119.jar");
  const stable = release("v26.4", "fabric-carpet-26.4+v261209.jar");
  const previous = release("v26.3", "fabric-carpet-26.3+v260915.jar");
  const fabric: FabricMeta = {
    game: [{ version: "26.4", stable: true }, { version: "26.3", stable: true }],
    loader: [{ version: "0.20.2", stable: false }, { version: "0.20.1", stable: true }],
    installer: [{ version: "1.1.2", stable: true }, { version: "1.1.1", stable: false }],
  };

  it("selects the release and the stable launcher for the candidate Java version", () => {
    expect(selectCarpet("26.4", [beta, stable, previous], fabric)).toEqual({
      status: "available",
      launcher: { loaderVersion: "0.20.1", installerVersion: "1.1.2", url: "https://meta.fabricmc.net/v2/versions/loader/26.4/0.20.1/1.1.2/server/jar" },
      mod: { version: "26.4+v261209", url: "https://github.com/gnembon/fabric-carpet/releases/download/v26.4/fabric-carpet-26.4%2Bv261209.jar", sha256: "a".repeat(64) },
    });
  });

  it("waits when only snapshot builds or other versions exist", () => {
    expect(selectCarpet("26.4", [beta, previous], fabric)).toEqual({ status: "waiting", missing: ["carpet"] });
    expect(selectCarpet("26.4", [{ ...stable, draft: true }, { ...stable, prerelease: true }], fabric)).toEqual({ status: "waiting", missing: ["carpet"] });
    expect(selectCarpet("26.4.1", [stable], fabric)).toEqual({ status: "waiting", missing: ["fabric", "carpet"] });
  });

  it("waits when Fabric does not support the candidate yet", () => {
    expect(selectCarpet("26.4", [stable], { ...fabric, game: [{ version: "26.3", stable: true }] })).toEqual({ status: "waiting", missing: ["fabric"] });
  });

  it("fails on an unexpected upstream format", () => {
    expect(() => selectCarpet("26.4", [release("v26.4", "fabric-carpet-26.4+v261209.jar", null)], fabric)).toThrow("SHA-256 missing");
    expect(() => selectCarpet("26.4", [stable], { ...fabric, loader: [] })).toThrow("stable Fabric Loader");
  });
});

describe("candidate axes (#1286)", () => {
  const item = (version: string) => ({ version, url: `https://example.invalid/${version}` });
  const config = (java: string, bedrock: string, chunker: string): CanaryConfig =>
    ({ java: item(java), carpet: { minecraftVersion: java }, bedrock: item(bedrock), chunker: { ...item(chunker), sha256: chunker } });
  const previous = config("26.3", "1.26.70.3", "1.21.0");
  const npm = (candidate: string) => ({ "@minecraft/server": { previous: "beta-1", latestBeta: "preview", candidate } });
  const statuses = (candidate: CanaryConfig, beta = "beta-1") => {
    const geyser = { javaVersion: "26.3", bedrockVersion: "1.26.70" };
    const axes = selectAxes(previous, candidate, npm(beta), geyserSeriesMismatches(geyser, { java: candidate.java, bedrock: previous.bedrock }));
    return [axes.bedrock.status, axes.chunker.status, axes.java.status];
  };

  it("runs BDS and Chunker while Java waits for the Geyser mappings (12/21 candidates)", () => {
    expect(statuses(config("26.4.1", "1.26.71.1", "1.22.1"), "beta-2")).toEqual(["candidate", "candidate", "waiting"]);
  });

  it("does not make Java wait for a Bedrock series mismatch", () => {
    expect(statuses(config("26.3.1", "1.26.80.1", "1.21.0"))).toEqual(["candidate", "unchanged", "candidate"]);
  });

  it("skips axes that still match the pins, and notices a new beta or a replaced file", () => {
    expect(statuses(previous)).toEqual(["unchanged", "unchanged", "unchanged"]);
    expect(statuses(previous, "beta-2")).toEqual(["candidate", "unchanged", "unchanged"]);
    expect(statuses({ ...previous, chunker: { ...previous.chunker, sha256: "other" } })).toEqual(["unchanged", "candidate", "unchanged"]);
  });

  it("moves only the selected axis, and Carpet together with Java", () => {
    const candidate = config("26.4.1", "1.26.71.1", "1.22.1");
    expect(axisConfig(previous, candidate, "bedrock")).toEqual({ ...previous, bedrock: candidate.bedrock });
    expect(axisConfig(previous, candidate, "chunker")).toEqual({ ...previous, chunker: candidate.chunker });
    expect(axisConfig(previous, candidate, "java")).toEqual({ ...previous, java: candidate.java, carpet: candidate.carpet });
  });

  it("splits every axis like the PR CI and leaves Java measurements out of the Chunker axis", () => {
    const workflow = readFileSync(new URL("../.github/workflows/version-canary-axis.yml", import.meta.url), "utf8");
    const timeoutMinutes = Number(/^  servers:\n(?: {4}.*\n)*? {4}timeout-minutes: (\d+)\n/m.exec(workflow)?.[1]);
    expect(timeoutMinutes).toBeGreaterThan(0);
    const files = (axis: "bedrock" | "chunker" | "java") => {
      const jobs = canaryServerJobs(axis, false);
      // 本数は version-canary-axis.yml の max-parallel で順に流すので制限しない（#1343）。1 ジョブが打ち切りに収まることを確かめる。1.21 は見積もりからのずれの実測の最大（#1226）
      expect(jobs.filter((job) => estimateSeconds(job) * 1.21 + setupSeconds > timeoutMinutes * 60).map((job) => job.name)).toEqual([]);
      expect(jobs.flatMap((job) => job.skipJava).sort()).toEqual(jobs.flatMap((job) => job.scenarios).sort());
      return jobs.flatMap((job) => job.files);
    };
    const measurement = "poc/damage/java.servers.test.ts";
    expect(files("bedrock")).toContain(measurement);
    expect(files("java")).toContain(measurement);
    expect(files("chunker")).not.toContain(measurement);
    expect(files("chunker")).toContain("poc/terrain-converter/chunker.servers.test.ts");
    expect(canaryServerJobs("bedrock", true).map((job) => job.files)).toEqual([representativeTests]);
  });
});
