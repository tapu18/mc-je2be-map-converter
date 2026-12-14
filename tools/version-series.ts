// Geyser 対応表の版と、検証・出力に使う固定版（tools/servers.json）の系列を突き合わせる（#362）。
// 系列の規則の根拠は docs/workflow.md の「Geyser 対応表の版上げ」。

/** BE の安定版 1.A.BC.D は、1.A.B0 が機能版、1 の位と4番目が修正版。例：1.26.66.1 → 1.26.60。 */
export function bedrockSeries(version: string): string {
  const match = /^1\.(\d+)\.(\d+)(?:\.\d+)?$/.exec(version);
  if (!match) throw new Error(`unexpected Bedrock version: ${version}`);
  return `1.${match[1]}.${Math.floor(Number(match[2]) / 10) * 10}`;
}

/** JE の年番号の版 YY.N[.P] は YY.N が機能版、P が修正版。旧来の 1.X.Y は 3 つ目まで別の版として扱う。 */
export function javaSeries(version: string): string {
  const year = /^(\d+)\.(\d+)(?:\.\d+)?$/.exec(version);
  if (!year) throw new Error(`unexpected Java version: ${version}`);
  if (year[1] !== "1") return `${year[1]}.${year[2]}`;
  const legacy = /^1\.(\d+)(?:\.(\d+))?$/.exec(version);
  if (!legacy) throw new Error(`unexpected Java version: ${version}`);
  return `1.${legacy[1]}.${legacy[2] ?? "0"}`;
}

export type GeyserVersions = { readonly javaVersion: string; readonly bedrockVersion: string };
export type ServerVersions = { readonly java: { readonly version: string }; readonly bedrock: { readonly version: string } };

/** 系列のずれを返す。空なら一致。 */
export function geyserSeriesMismatches(geyser: GeyserVersions, servers: ServerVersions): string[] {
  const problems: string[] = [];
  if (javaSeries(geyser.javaVersion) !== javaSeries(servers.java.version)) {
    problems.push(`Java: Geyser mappings are for ${geyser.javaVersion} (series ${javaSeries(geyser.javaVersion)}), tools/servers.json pins ${servers.java.version} (series ${javaSeries(servers.java.version)})`);
  }
  if (bedrockSeries(geyser.bedrockVersion) !== bedrockSeries(servers.bedrock.version)) {
    problems.push(`Bedrock: Geyser mappings are for ${geyser.bedrockVersion} (series ${bedrockSeries(geyser.bedrockVersion)}), tools/servers.json pins ${servers.bedrock.version} (series ${bedrockSeries(servers.bedrock.version)})`);
  }
  return problems;
}

/** 擬似プレイヤー検証（JavaServer.startCarpet）と素のサーバーの Java 版のずれを返す。空なら一致（#854）。 */
export function carpetVersionMismatches(servers: { readonly java: { readonly version: string }; readonly carpet: { readonly minecraftVersion: string; readonly launcher: { readonly url: string }; readonly mod: { readonly version: string } } }): string[] {
  const { java, carpet } = servers;
  const problems: string[] = [];
  const expected = `java.version in tools/servers.json is ${java.version}`;
  if (carpet.minecraftVersion !== java.version) problems.push(`carpet.minecraftVersion is ${carpet.minecraftVersion}, but ${expected}`);
  // minecraftVersion だけを書き換えて、配布物を古い版のまま残す漏れも見つける。
  if (!carpet.launcher.url.includes(`/versions/loader/${java.version}/`)) problems.push(`carpet.launcher.url is ${carpet.launcher.url}, but ${expected}`);
  if (!carpet.mod.version.startsWith(`${java.version}+`)) problems.push(`carpet.mod.version is ${carpet.mod.version}, but ${expected}`);
  return problems;
}

/** BE の版に追従して固定している値（#844）。 */
export type BedrockPins = {
  /** 変換器が生成するパックに書く版（packages/converter/src/bedrock-target.ts） */
  readonly converter: {
    readonly scriptApi: string;
    readonly scriptUi: string;
    readonly minEngineVersion: readonly number[];
    readonly chunkerFormat: string;
  };
  /** packages/runtime-host/package.json の dependencies */
  readonly runtimeHost: Readonly<Record<string, string>>;
  /** packages/bridge-pack/pack/manifest.json の min_engine_version */
  readonly bridgePackMinEngineVersion: readonly number[];
  /** Chunker の上書き表を計測した組み合わせ（packages/converter/src/chunker-block-mappings.ts の measured） */
  readonly measured: {
    readonly format: string;
    readonly chunkerSha256: string;
    readonly geyserRevision: string;
    readonly geyserBlocksSha256: string;
    readonly javaBlocksSha256: string;
  };
  readonly geyser: { readonly revision: string; readonly sha256: { readonly "blocks.nbt": string; readonly "java-blocks.json": string } };
  readonly servers: { readonly bedrock: { readonly version: string }; readonly chunker: { readonly sha256: string; readonly latestBedrockFormat: string } };
};

/** Chunker の形式名は BE の 1.A.B を BEDROCK_RA_B と書く。 */
function chunkerFormatVersion(format: string): [number, number] {
  const match = /^BEDROCK_R(\d+)_(\d+)$/.exec(format);
  if (!match) throw new Error(`unexpected Chunker format: ${format}`);
  return [Number(match[1]), Number(match[2])];
}

/**
 * 変換に使う形式。BDS の系列の形式か、固定した Chunker が出力できる最新の形式の、古い方。
 * Chunker のリリースが BDS より遅れている間は、BDS が読み込み時に古い形式を更新する（#850）。
 */
export function expectedChunkerFormat(bedrockVersion: string, latestChunkerFormat: string): string {
  const series = `BEDROCK_R${bedrockSeries(bedrockVersion).split(".").slice(1).join("_")}`;
  const [a, b] = chunkerFormatVersion(series), [c, d] = chunkerFormatVersion(latestChunkerFormat);
  return a < c || (a === c && b <= d) ? series : latestChunkerFormat;
}

/** 固定値のずれを返す。空なら一致。 */
export function bedrockPinMismatches(pins: BedrockPins): string[] {
  const { converter, runtimeHost, measured, geyser, servers } = pins;
  const problems: string[] = [];
  const compare = (name: string, actual: string, source: string, expected: string | undefined, hint = "") => {
    if (actual !== expected) problems.push(`${name} is ${actual}, but ${source} is ${expected}${hint}`);
  };
  const runtime = "packages/runtime-host/package.json";
  compare("SCRIPT_API_VERSION", converter.scriptApi, `@minecraft/server in ${runtime}`, runtimeHost["@minecraft/server"]);
  compare("SCRIPT_UI_VERSION", converter.scriptUi, `@minecraft/server-ui in ${runtime}`, runtimeHost["@minecraft/server-ui"]);

  const series = bedrockSeries(servers.bedrock.version);
  const pinned = `the series of BDS ${servers.bedrock.version} in tools/servers.json`;
  compare("MIN_ENGINE_VERSION", converter.minEngineVersion.join("."), pinned, series);
  compare("min_engine_version in packages/bridge-pack/pack/manifest.json", pins.bridgePackMinEngineVersion.join("."), pinned, series);
  compare("DEFAULT_CHUNKER_FORMAT", converter.chunkerFormat, `the older of ${pinned} and chunker.latestBedrockFormat`,
    expectedChunkerFormat(servers.bedrock.version, servers.chunker.latestBedrockFormat));

  // ずれると terrainCommandMappings が上書き表を黙って使わなくなる。値だけを合わせず、表を計測し直す。
  const remeasure = "; chunker-block-overrides.json would be silently ignored. Re-measure the Chunker block states (#111, #323) and update the overrides together with `measured`";
  compare("measured.format", measured.format, "DEFAULT_CHUNKER_FORMAT", converter.chunkerFormat, remeasure);
  compare("measured.chunkerSha256", measured.chunkerSha256, "chunker.sha256 in tools/servers.json", servers.chunker.sha256, remeasure);
  compare("measured.geyserRevision", measured.geyserRevision, "GEYSER_SOURCE.revision", geyser.revision, remeasure);
  compare("measured.geyserBlocksSha256", measured.geyserBlocksSha256, "GEYSER_SOURCE.sha256[\"blocks.nbt\"]", geyser.sha256["blocks.nbt"], remeasure);
  compare("measured.javaBlocksSha256", measured.javaBlocksSha256, "GEYSER_SOURCE.sha256[\"java-blocks.json\"]", geyser.sha256["java-blocks.json"], remeasure);
  return problems;
}
