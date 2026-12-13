import { describe, expect, it } from "vitest";
import { selectBedrockBeta, selectCarpet, type CarpetRelease, type FabricMeta } from "./version-canary-select.ts";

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
