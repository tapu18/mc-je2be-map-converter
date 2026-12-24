// 週次の Version canary（.github/workflows/version-canary.yml）。CI の使い捨て checkout でのみ実行する。
//   node tools/version-canary.ts detect        公式配布情報から候補の版を集め、軸ごとの扱いを決める（ファイルは仮更新しない）
//   node tools/version-canary.ts apply <軸>    detect の結果のうち、1 つの軸だけを固定版に重ねる（ほかの軸は固定版のまま。#1286）
//   node tools/version-canary.ts plan <軸>     その軸で動かす実機テストの matrix を出す
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AXES, axisConfig, canaryServerJobs, isAxis, selectAxes, selectBedrockBeta, selectCarpet, type Axis, type CarpetRelease, type Detected, type FabricVersion } from "./version-canary-select.ts";
import { formatOutcomes, skippedOutcomes } from "./version-canary-report.ts";
import { carpetVersionMismatches, geyserSeriesMismatches } from "./version-series.ts";
import { GEYSER_SOURCE } from "../packages/converter/src/geyser-source.ts";

const out = "servers/version-canary";
const detectedPath = `${out}/detected.json`;
const pkgPath = "packages/bridge-pack/package.json";
const writeJson = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
const output = (name: string, value: string) => { if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`); };

/** 軸ごとの versions.json。candidate はその軸だけを上げた構成 */
function writeAxisVersions(axis: Axis, detected: Detected): string {
  const directory = `${out}/axes/${axis}`;
  mkdirSync(directory, { recursive: true });
  const { previous, candidate, axes, npm, stableServer, geyser, carpet } = detected;
  writeJson(`${directory}/versions.json`, {
    axis, ...axes[axis], previous, candidate: axisConfig(previous, candidate, axis),
    ...(axis === "bedrock" ? { npm, stableServer } : {}), ...(axis === "java" ? { carpet } : {}), geyser,
  });
  return directory;
}

async function get(url: string): Promise<Response> {
  const headers = new Headers({ "User-Agent": "je2be-version-canary", Accept: "application/json" });
  const token = process.env.GITHUB_TOKEN;
  if (token && new URL(url).origin === "https://api.github.com") headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) });
  if (!response.ok) {
    const remaining = response.headers.get("x-ratelimit-remaining") ?? "unavailable";
    throw new Error(`${url}: HTTP ${response.status} (x-ratelimit-remaining: ${remaining})`);
  }
  return response;
}
async function json(url: string): Promise<any> { return (await get(url)).json(); }
async function detect(): Promise<void> {
  mkdirSync(out, { recursive: true });
  const config = JSON.parse(readFileSync("tools/servers.json", "utf8"));
  const previous = structuredClone(config);
  const links = await json("https://net-secondary.web.minecraft-services.net/api/v1.0/download/links");
  const bdsUrl = links.result.links.find((x: any) => x.downloadType === "serverBedrockLinux")?.downloadUrl as string | undefined;
  const bdsVersion = bdsUrl?.match(/^https:\/\/www\.minecraft\.net\/bedrockdedicatedserver\/bin-linux\/bedrock-server-([\d.]+)\.zip$/)?.[1];
  if (!bdsVersion) throw new Error("BDS Linux stable URL not found or unexpected");
  config.bedrock = { version: bdsVersion, url: bdsUrl };
  const manifest = await json("https://piston-meta.mojang.com/mc/game/version_manifest_v2.json");
  const entry = manifest.versions.find((x: any) => x.id === manifest.latest.release && x.type === "release");
  if (!entry) throw new Error("Java release missing from manifest");
  const javaMeta = await json(entry.url);
  if (entry.id !== config.java.version) {
    const jar = Buffer.from(await (await get(javaMeta.downloads.server.url)).arrayBuffer());
    if (createHash("sha1").update(jar).digest("hex") !== javaMeta.downloads.server.sha1) throw new Error("Java server SHA-1 mismatch");
    // 成果物に Mojang の jar を含めないよう、出力先とは別の場所で読む。
    const work = mkdtempSync(join(tmpdir(), "version-canary-"));
    const outer = join(work, "server.jar");
    const inner = join(work, "inner.jar");
    writeFileSync(outer, jar);
    const entries = execFileSync("unzip", ["-Z1", outer], { encoding: "utf8" }).split("\n").filter((x) => /^META-INF\/versions\/[^/]+\/[^/]+\.jar$/.test(x));
    if (entries.length !== 1) throw new Error("Java bundled server jar missing");
    writeFileSync(inner, execFileSync("unzip", ["-p", outer, entries[0]!], { maxBuffer: 128 * 1024 * 1024 }));
    const metadata = JSON.parse(execFileSync("unzip", ["-p", inner, "version.json"], { encoding: "utf8" }));
    rmSync(work, { recursive: true, force: true });
    if (metadata.id !== entry.id || !Number.isSafeInteger(metadata.world_version)) throw new Error("Java version.json mismatch");
    const pack = metadata.pack_version;
    config.java = { version: entry.id, dataVersion: metadata.world_version, packFormat: pack.data ?? pack.data_major, packMinor: pack.data_minor ?? 0, url: javaMeta.downloads.server.url, sha1: javaMeta.downloads.server.sha1 };
  }
  const release = await json("https://api.github.com/repos/HiveGamesOSS/Chunker/releases/latest");
  const asset = release.assets.find((x: any) => x.name === `chunker-cli-${release.tag_name}.jar`);
  if (!asset || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) throw new Error("Chunker CLI asset or SHA-256 missing");
  config.chunker = { ...config.chunker, version: release.tag_name, url: asset.browser_download_url, sha256: asset.digest.slice(7) };
  // Carpet は Java より遅れて対応する。候補の Java 版の配布がなければ固定版を残し、対応待ちとして記録する（#854）。
  const carpetReleases = await json("https://api.github.com/repos/gnembon/fabric-carpet/releases?per_page=100") as CarpetRelease[];
  const fabricMeta = (kind: string) => json(`https://meta.fabricmc.net/v2/versions/${kind}`) as Promise<FabricVersion[]>;
  const carpetSelection = selectCarpet(config.java.version, carpetReleases, {
    game: await fabricMeta("game"), loader: await fabricMeta("loader"), installer: await fabricMeta("installer"),
  });
  if (carpetSelection.status === "available" && config.carpet.minecraftVersion !== config.java.version) {
    const { launcher, mod } = carpetSelection;
    // Fabric meta は起動 jar のハッシュを公開していないため、取得して計算する。
    const sha256 = createHash("sha256").update(Buffer.from(await (await get(launcher.url)).arrayBuffer())).digest("hex");
    config.carpet = { ...config.carpet, minecraftVersion: config.java.version, launcher: { ...launcher, sha256 }, mod };
  }
  const carpet = {
    javaVersion: config.java.version,
    ...carpetSelection,
    latestRelease: carpetReleases[0]?.tag_name,
    // 対応待ちの間は空にならず、npm run check も落ちる（tools/version-series.test.ts）。
    versionMismatches: carpetVersionMismatches(config),
  };
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const npmVersions: Record<string, { previous: string; latestBeta: string; candidate: string }> = {};
  const runtime = JSON.parse(readFileSync("packages/runtime-host/package.json", "utf8"));
  const stableServer: { pinned: string; latest?: string } = { pinned: runtime.dependencies["@minecraft/server"] };
  for (const name of Object.keys(pkg.dependencies).filter((x) => x.startsWith("@minecraft/"))) {
    const registry = await json(`https://registry.npmjs.org/${encodeURIComponent(name)}`);
    if (name === "@minecraft/server") {
      if (!/^\d+\.\d+\.\d+$/.test(stableServer.pinned) || !Object.hasOwn(registry.versions, stableServer.pinned)) {
        throw new Error(`invalid pinned stable @minecraft/server version: ${stableServer.pinned}`);
      }
      // 製品の最低 API 版を保持し、新しい BDS がその版で生成したワールドを起動できるかを試す。
      stableServer.latest = registry["dist-tags"].latest;
    }
    // beta の dist-tag は preview を指すこともある。BDS と同じ stable 系列だけを使う。
    const tagged = registry["dist-tags"].beta as string;
    const candidate = selectBedrockBeta(Object.keys(registry.versions as object), bdsVersion, tagged);
    npmVersions[name] = { previous: pkg.dependencies[name], latestBeta: tagged, candidate };
  }
  // Geyser の対応表は自動で上げない。最新 revision と、使っているファイルの変化だけを記録する（#362）。
  const geyserRepo = "GeyserMC/mappings";
  const geyserBranch = (await json(`https://api.github.com/repos/${geyserRepo}`)).default_branch as string;
  const geyserHead = await json(`https://api.github.com/repos/${geyserRepo}/commits/${encodeURIComponent(geyserBranch)}`);
  const geyserLatest = geyserHead.sha as string;
  if (!/^[a-f0-9]{40}$/.test(geyserLatest)) throw new Error("Geyser latest revision missing");
  const geyserFiles: Record<string, { changed: boolean; pinnedSha256: string; latestSha256: string }> = {};
  for (const name of ["blocks.nbt", "items.json", "sounds.json", "particles.json", "LICENSE"] as const) {
    // compare API のファイル一覧は 300 件で切れるため、内容のハッシュで比べる。
    const bytes = Buffer.from(await (await get(`https://raw.githubusercontent.com/${geyserRepo}/${geyserLatest}/${name}`)).arrayBuffer());
    const latestSha256 = createHash("sha256").update(bytes).digest("hex");
    geyserFiles[name] = { changed: latestSha256 !== GEYSER_SOURCE.sha256[name], pinnedSha256: GEYSER_SOURCE.sha256[name], latestSha256 };
  }
  const geyser = {
    pinned: { revision: GEYSER_SOURCE.revision, javaVersion: GEYSER_SOURCE.javaVersion, bedrockVersion: GEYSER_SOURCE.bedrockVersion },
    latest: { revision: geyserLatest, date: geyserHead.commit?.committer?.date as string | undefined, message: (geyserHead.commit?.message as string | undefined)?.split("\n", 1)[0] },
    revisionChanged: geyserLatest !== GEYSER_SOURCE.revision,
    usedFilesChanged: Object.values(geyserFiles).some((x) => x.changed),
    files: geyserFiles,
    // 候補版に対する系列のずれ。空でなければ npm run check も落ちる（tools/version-series.test.ts）。
    seriesMismatches: geyserSeriesMismatches(GEYSER_SOURCE, config),
  };
  const axes = selectAxes(previous, config, npmVersions, geyserSeriesMismatches(GEYSER_SOURCE, { java: config.java, bedrock: previous.bedrock }));
  const detected: Detected = { axes, previous, candidate: config, npm: npmVersions, stableServer, geyser, carpet };
  writeJson(detectedPath, detected);
  // 動かさない軸も、理由と版を同じ形で残す。
  for (const axis of AXES) {
    const { status } = axes[axis];
    if (status !== "candidate") writeFileSync(`${writeAxisVersions(axis, detected)}/outcomes.txt`, formatOutcomes(skippedOutcomes(status)));
  }
  output("axes", JSON.stringify(AXES.filter((axis) => axes[axis].status === "candidate")));
  console.log(JSON.stringify(detected, null, 2));
}

function apply(axis: Axis): void {
  const detected = JSON.parse(readFileSync(detectedPath, "utf8")) as Detected;
  if (detected.axes[axis].status !== "candidate") throw new Error(`${axis} is not a candidate axis`);
  writeAxisVersions(axis, detected);
  writeJson("tools/servers.json", axisConfig(detected.previous, detected.candidate, axis));
  if (axis !== "bedrock") return;
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  for (const [name, { candidate }] of Object.entries(detected.npm)) pkg.dependencies[name] = candidate;
  writeJson(pkgPath, pkg);
  // manifest の API module version は npm の prerelease suffix を除いたもの。
  const moduleVersion = pkg.dependencies["@minecraft/server"].match(/^(\d+\.\d+\.\d+-beta)/)?.[1];
  if (!moduleVersion) throw new Error("unexpected @minecraft/server version");
  const pocManifests = readdirSync("poc", { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => `poc/${entry.name}/pack/manifest.json`)
    .filter(path => existsSync(path));
  for (const path of ["packages/bridge-pack/pack/manifest.json", ...pocManifests]) {
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    const dependency = manifest.dependencies?.find((dep: { module_name: string; version: unknown }) =>
      dep.module_name === "@minecraft/server" && typeof dep.version === "string" && dep.version.endsWith("-beta"));
    if (!dependency || dependency.version === moduleVersion) continue;
    dependency.version = moduleVersion;
    writeJson(path, manifest);
  }
}

const [mode, axis] = process.argv.slice(2);
if (mode === "detect" && axis === undefined) await detect();
else if (mode === "apply" && isAxis(axis)) apply(axis);
else if (mode === "plan" && isAxis(axis)) {
  const jobs = canaryServerJobs(axis, process.env.GITHUB_EVENT_NAME === "pull_request");
  const matrix = JSON.stringify({ include: jobs });
  console.log(matrix);
  output("matrix", matrix);
  output("jobs", JSON.stringify(jobs.map(({ name }) => name)));
} else throw new Error(`Usage: node tools/version-canary.ts detect | apply <${AXES.join("|")}> | plan <${AXES.join("|")}>`);
