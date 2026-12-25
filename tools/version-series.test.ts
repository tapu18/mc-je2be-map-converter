import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_CHUNKER_FORMAT, MIN_ENGINE_VERSION, SCRIPT_API_VERSION, SCRIPT_UI_VERSION } from "../packages/converter/src/bedrock-target.ts";
import { measured } from "../packages/converter/src/chunker-block-mappings.ts";
import { GEYSER_SOURCE } from "../packages/converter/src/geyser-source.ts";
import { bedrockPinMismatches, bedrockSeries, carpetVersionMismatches, expectedChunkerFormat, geyserSeriesMismatches, javaSeries, type BedrockPins } from "./version-series.ts";

const json = (path: string) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
const servers = json("tools/servers.json");

describe("Geyser mapping version series (#362)", () => {
  it("matches the pinned Java server and BDS", () => {
    // 失敗したら docs/workflow.md の「Geyser 対応表の版上げ」に従う。
    expect(geyserSeriesMismatches(GEYSER_SOURCE, servers)).toEqual([]);
  });

  it("fails when BDS moves to the next feature release without new mappings", () => {
    const drifted = { ...servers, bedrock: { ...servers.bedrock, version: "1.26.80.1" } };
    expect(geyserSeriesMismatches(GEYSER_SOURCE, drifted)).toEqual([expect.stringMatching(/^Bedrock: .*1\.26\.80\.1 \(series 1\.26\.80\)/)]);
  });

  it("fails when the Java server moves to the next release without new mappings", () => {
    const drifted = { ...servers, java: { ...servers.java, version: "26.4" } };
    expect(geyserSeriesMismatches(GEYSER_SOURCE, drifted)).toEqual([expect.stringMatching(/^Java: .*26\.4 \(series 26\.4\)/)]);
  });

  it("treats hotfixes as the same series", () => {
    expect(bedrockSeries("1.26.60")).toBe("1.26.60");
    expect(bedrockSeries("1.26.66.1")).toBe("1.26.60");
    expect(bedrockSeries("1.21.111.1")).toBe("1.21.110");
    expect(bedrockSeries("1.26.3")).toBe("1.26.0");
    expect(javaSeries("26.1.2")).toBe("26.1");
    expect(javaSeries("26.3")).toBe("26.3");
    expect(javaSeries("1.21")).toBe("1.21.0");
    expect(javaSeries("1.21.4")).not.toBe(javaSeries("1.21.5"));
    expect(() => bedrockSeries("26.60")).toThrow("unexpected Bedrock version");
  });
});

describe("Carpet server version (#854)", () => {
  it("matches the pinned Java server", () => {
    // 失敗したら docs/workflow.md の「サーバー・API の版上げ」に従う。
    expect(carpetVersionMismatches(servers)).toEqual([]);
  });

  it("fails when only the Java server moves, including a hotfix", () => {
    for (const version of ["99.1", `${servers.java.version}.9`]) {
      expect(carpetVersionMismatches({ ...servers, java: { ...servers.java, version } })).toEqual([
        expect.stringMatching(/^carpet\.minecraftVersion is /),
        expect.stringMatching(/^carpet\.launcher\.url is /),
        expect.stringMatching(/^carpet\.mod\.version is /),
      ]);
    }
  });

  it("fails when carpet.minecraftVersion alone differs", () => {
    const drifted = { ...servers, carpet: { ...servers.carpet, minecraftVersion: "1.0" } };
    expect(carpetVersionMismatches(drifted)).toEqual([`carpet.minecraftVersion is 1.0, but java.version in tools/servers.json is ${servers.java.version}`]);
  });

  it("fails when carpet.minecraftVersion moves without the downloads", () => {
    const drifted = { ...servers, java: { ...servers.java, version: "99.1" }, carpet: { ...servers.carpet, minecraftVersion: "99.1" } };
    expect(carpetVersionMismatches(drifted)).toEqual([expect.stringMatching(/^carpet\.launcher\.url is /), expect.stringMatching(/^carpet\.mod\.version is /)]);
  });
});

describe("Bedrock version pins (#844)", () => {
  const pins: BedrockPins = {
    converter: { scriptApi: SCRIPT_API_VERSION, scriptUi: SCRIPT_UI_VERSION, minEngineVersion: MIN_ENGINE_VERSION, chunkerFormat: DEFAULT_CHUNKER_FORMAT },
    runtimeHost: json("packages/runtime-host/package.json").dependencies,
    bridgePackMinEngineVersion: json("packages/bridge-pack/pack/manifest.json").header.min_engine_version,
    measured,
    geyser: GEYSER_SOURCE,
    servers,
  };
  const { converter } = pins;

  it("agree with each other", () => {
    // 失敗したら docs/workflow.md の「サーバー・API の版上げ」に従う。
    expect(bedrockPinMismatches(pins)).toEqual([]);
  });

  it("uses the BDS series unless the pinned Chunker cannot write it yet (#850)", () => {
    expect(expectedChunkerFormat("1.26.70.3", "BEDROCK_R26_60")).toBe("BEDROCK_R26_60");
    expect(expectedChunkerFormat("1.26.70.3", "BEDROCK_R26_70")).toBe("BEDROCK_R26_70");
    expect(expectedChunkerFormat("1.26.70.3", "BEDROCK_R27_0")).toBe("BEDROCK_R26_70");
    expect(() => expectedChunkerFormat("1.26.70.3", "JAVA_R26_3")).toThrow("unexpected Chunker format");
  });

  it.each<[string, Partial<BedrockPins>, RegExp[]]>([
    ["@minecraft/server", { converter: { ...converter, scriptApi: "0.0.1" } }, [/^SCRIPT_API_VERSION is 0\.0\.1/]],
    ["@minecraft/server-ui", { converter: { ...converter, scriptUi: "0.0.1" } }, [/^SCRIPT_UI_VERSION is 0\.0\.1/]],
    ["a runtime-host dependency", { runtimeHost: { ...pins.runtimeHost, "@minecraft/server-ui": "0.0.1" } }, [/^SCRIPT_UI_VERSION .* is 0\.0\.1$/]],
    ["the converter min_engine_version", { converter: { ...converter, minEngineVersion: [1, 20, 0] } }, [/^MIN_ENGINE_VERSION is 1\.20\.0/]],
    ["the bridge pack min_engine_version", { bridgePackMinEngineVersion: [1, 20, 0] }, [/^min_engine_version in packages\/bridge-pack.* is 1\.20\.0/]],
    ["the Chunker format", { converter: { ...converter, chunkerFormat: "BEDROCK_R20_0" } }, [/^DEFAULT_CHUNKER_FORMAT is BEDROCK_R20_0/, /^measured\.format .*Re-measure/]],
    ["the BDS feature release", { servers: { ...servers, bedrock: { version: "1.99.0.1" } } }, [/^MIN_ENGINE_VERSION .* is 1\.99\.0$/, /^min_engine_version in .* is 1\.99\.0$/]],
    ["the formats supported by Chunker", { servers: { ...servers, chunker: { ...servers.chunker, latestBedrockFormat: "BEDROCK_R26_60" } } }, [/^DEFAULT_CHUNKER_FORMAT .* is BEDROCK_R26_60$/]],
    ["the Chunker jar", { servers: { ...servers, chunker: { ...servers.chunker, sha256: "other" } } }, [/^measured\.chunkerSha256 .*Re-measure/]],
    ["the Geyser revision", { geyser: { ...GEYSER_SOURCE, revision: "other" } }, [/^measured\.geyserRevision .*Re-measure/]],
    ["the Geyser block table", { geyser: { ...GEYSER_SOURCE, sha256: { ...GEYSER_SOURCE.sha256, "blocks.nbt": "other" } } }, [/^measured\.geyserBlocksSha256 .*Re-measure/]],
    ["the Java block report", { geyser: { ...GEYSER_SOURCE, sha256: { ...GEYSER_SOURCE.sha256, "java-blocks.json": "other" } } }, [/^measured\.javaBlocksSha256 .*Re-measure/]],
    ["the measured format", { measured: { ...measured, format: "other" } }, [/^measured\.format is other.*Re-measure/]],
  ])("fails when only %s moves", (_name, drift, expected) => {
    expect(bedrockPinMismatches({ ...pins, ...drift })).toEqual(expected.map(pattern => expect.stringMatching(pattern)));
  });
});
