import { readFileSync } from "node:fs";
import { loadPlaytestScenarios, loadScenarios } from "../packages/bridge/src/scenario/load.ts";
import { assign } from "./server-test-groups.ts";
import { planServerTests, type ServerJob } from "./server-test-plan.ts";

/**
 * 候補を試す軸（#1286）。1 つの軸だけを候補の版にし、ほかは固定版のままにする。
 * Java が対応待ちの間も、BE と Chunker の結果が Java の失敗に埋もれないようにするため。
 */
export const AXES = ["bedrock", "chunker", "java"] as const;
export type Axis = typeof AXES[number];
export const isAxis = (value: string | undefined): value is Axis => AXES.some((axis) => axis === value);

/** candidate は動かす。unchanged は固定版と同じ、waiting は対応表（Geyser）の対応待ちで、どちらも動かさない */
export type AxisStatus = "candidate" | "unchanged" | "waiting";
type Versioned = { readonly version: string; readonly url: string };
/** tools/servers.json のうち、軸の判定に使う部分 */
export type CanaryConfig = { readonly java: Versioned; readonly carpet: object; readonly bedrock: Versioned; readonly chunker: Versioned & { readonly sha256: string } };
export type NpmCandidates = Readonly<Record<string, { readonly previous: string; readonly latestBeta: string; readonly candidate: string }>>;
export type AxisSelections = Readonly<Record<Axis, { readonly status: AxisStatus; readonly reasons: readonly string[] }>>;
export type Detected = {
  readonly axes: AxisSelections; readonly previous: CanaryConfig; readonly candidate: CanaryConfig;
  readonly npm: NpmCandidates; readonly stableServer: unknown; readonly geyser: unknown; readonly carpet: unknown;
};

/** geyserMismatches は候補の Java と固定の BDS に対する Geyser の対応表の系列のずれ（geyserSeriesMismatches） */
export function selectAxes(previous: CanaryConfig, candidate: CanaryConfig, npm: NpmCandidates, geyserMismatches: readonly string[]): AxisSelections {
  const changes = (name: string, from: string, to: string) => from === to ? [] : [`${name}: ${from} → ${to}`];
  const moved = (name: string, from: Versioned, to: Versioned) =>
    from.version === to.version ? changes(`${name} の配布物`, from.url, to.url) : changes(name, from.version, to.version);
  const axis = (reasons: string[]) => ({ status: reasons.length ? "candidate" as const : "unchanged" as const, reasons });
  const java = axis(moved("Java", previous.java, candidate.java));
  return {
    bedrock: axis([...moved("BDS", previous.bedrock, candidate.bedrock), ...Object.entries(npm).flatMap(([name, x]) => changes(name, x.previous, x.candidate))]),
    chunker: axis([moved("Chunker", previous.chunker, candidate.chunker), changes("Chunker の SHA-256", previous.chunker.sha256, candidate.chunker.sha256)].find((x) => x.length) ?? []),
    // 対応表は Java の版のブロック一覧と一致しないと作れず、実機テストの大半が準備で止まる。
    java: java.status === "candidate" && geyserMismatches.length ? { status: "waiting", reasons: [...java.reasons, ...geyserMismatches] } : java,
  };
}

/** 1 つの軸だけを候補にした構成。Carpet は Java と同じ版でなければならないので、Java の軸に含める */
export function axisConfig<T extends CanaryConfig>(previous: T, candidate: T, axis: Axis): T {
  if (axis === "java") return { ...previous, java: candidate.java, carpet: candidate.carpet };
  return { ...previous, [axis]: candidate[axis] };
}

/** PR の canary で動かす代表のテスト。Java と BDS、beta API と、安定版 API でのランタイムの読み込み（#635） */
export const representativeTests = ["packages/bridge/src/bridge.servers.test.ts", "packages/runtime-host/src/bundle.servers.test.ts"];

/** 軸の候補で動かす実機テスト。PR の CI と同じ分割で、隔離中のものは除く */
export function canaryServerJobs(axis: Axis, representative: boolean): ServerJob[] {
  if (representative) return [{ name: "representative", group: "mixed", files: representativeTests, scenarios: [], skipJava: [], playtests: [], quarantine: false }];
  const json = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
  return planServerTests(assign(), loadScenarios().map(({ id }) => id), undefined, false, json("./server-test-quarantine.json"),
    loadPlaytestScenarios().map(({ id }) => id), json("./server-test-durations.json"),
    // 計測専用の PoC は Java 版と BDS だけを測るので、Chunker では結果が変わらない。
    axis === "chunker" ? [] : undefined,
    // シナリオの Java の照合は省く。Java が固定版の軸では結果が変わらず、Java の軸では正解データの版が必ずずれる（再記録の差分で見る）。
    new Set());
}

/** BDS の安定版系列と一致する npm beta だけを候補にする。 */
export function selectBedrockBeta(versions: readonly string[], bedrock: string, tagged: string): string {
  const series = bedrock.split(".").slice(0, 3).join(".");
  const matches = versions.filter((v) => /^\d+\.\d+\.\d+-beta\.\d+\.\d+\.\d+-stable$/.test(v) && v.endsWith(`-beta.${series}-stable`));
  if (matches.includes(tagged)) return tagged;
  matches.sort((a, b) => {
    const left = a.split("-", 1)[0]!.split(".").map(Number);
    const right = b.split("-", 1)[0]!.split(".").map(Number);
    return left[0]! - right[0]! || left[1]! - right[1]! || left[2]! - right[2]!;
  });
  const selected = matches.at(-1);
  if (!selected) throw new Error(`no beta package matching BDS ${series}`);
  return selected;
}

export type CarpetRelease = {
  readonly tag_name: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly assets: readonly { readonly name: string; readonly browser_download_url: string; readonly digest?: string | null }[];
};
/** Fabric meta（/v2/versions）の game・loader・installer の項目。 */
export type FabricVersion = { readonly version: string; readonly stable: boolean };
export type FabricMeta = { readonly game: readonly FabricVersion[]; readonly loader: readonly FabricVersion[]; readonly installer: readonly FabricVersion[] };
export type CarpetSelection =
  | { readonly status: "available"; readonly launcher: { readonly loaderVersion: string; readonly installerVersion: string; readonly url: string }; readonly mod: { readonly version: string; readonly url: string; readonly sha256: string } }
  /** 対応待ち。missing は候補の Java 版にまだ対応していないもの。 */
  | { readonly status: "waiting"; readonly missing: readonly ("fabric" | "carpet")[] };

/** 候補の Java 版と同じ版の Fabric と Carpet を選ぶ（#854）。どちらかがなければ、例外にせず対応待ちを返す。 */
export function selectCarpet(java: string, releases: readonly CarpetRelease[], fabric: FabricMeta): CarpetSelection {
  // スナップショット用（26.4-beta-7+v261119 など）も prerelease の印なしで公開されるため、アセット名の版の完全一致で選ぶ。
  const prefix = `fabric-carpet-${java}+`;
  const asset = releases.filter((x) => !x.draft && !x.prerelease).flatMap((x) => x.assets).find((x) => x.name.startsWith(prefix) && x.name.endsWith(".jar"));
  const supported = fabric.game.some((x) => x.version === java);
  if (!asset || !supported) return { status: "waiting", missing: [...(supported ? [] : ["fabric" as const]), ...(asset ? [] : ["carpet" as const])] };
  if (!/^sha256:[a-f0-9]{64}$/.test(asset.digest ?? "")) throw new Error(`Carpet asset SHA-256 missing: ${asset.name}`);
  const loaderVersion = fabric.loader.find((x) => x.stable)?.version;
  const installerVersion = fabric.installer.find((x) => x.stable)?.version;
  if (!loaderVersion || !installerVersion) throw new Error("stable Fabric Loader or installer missing");
  return {
    status: "available",
    launcher: { loaderVersion, installerVersion, url: `https://meta.fabricmc.net/v2/versions/loader/${java}/${loaderVersion}/${installerVersion}/server/jar` },
    mod: { version: asset.name.slice("fabric-carpet-".length, -".jar".length), url: asset.browser_download_url, sha256: asset.digest!.slice("sha256:".length) },
  };
}
