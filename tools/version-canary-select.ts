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
