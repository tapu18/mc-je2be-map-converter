import { createHash } from "node:crypto";
import { constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, closeSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import AdmZip from "adm-zip";
import { blockEntities, child, nbt, rewriteRegion, type CommandBlockInfo } from "@je2be/core";
import { groupCommandChains } from "./command-chains.ts";
import { readWorldCommandBlocks } from "./command-rewrite.ts";
import { collectWarnings, reportSite, type ReportWarning } from "./convert-report.ts";
import { analyzeWorldConversion, type ConvertOptions } from "./convert.ts";
import { BEDROCK_DIMENSIONS, decompress, JavaWorld } from "./java-world.ts";
import { loadJavaGrammars } from "./java-grammars.ts";
import { overriddenGrammarVersion } from "./world-grammar.ts";
import { readJavaValidationContext } from "./validation-context.ts";
import { copyWorldTree } from "./world-copy.ts";
import { readDatapackDirectory, readDatapackZip } from "./zip.ts";

type Position = CommandBlockInfo["pos"];
type FunctionTarget = { kind: "function"; pack: string; functions: string[] };
type ChainTarget = { kind: "chain"; dimension: string; head: Position };
type Target = FunctionTarget | ChainTarget;
type FileEntry = { path: string; originalSha256: string | null; sha256: string };
type Verification = { scenario: string; failedBefore: true; java: "passed"; bedrock: "passed"; runs: number; converter: string; sha256: string };
export type Tier3Result = {
  id: string;
  target: Target | null;
  status: "adopted" | "unsupported";
  reason: string;
  summary?: string;
  differences: string[];
  verification: unknown;
};

const sha256 = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");
const jsonHash = (value: unknown): string => sha256(JSON.stringify(value));
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const string = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string");
const hash = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const segment = (name: string): boolean => !!name && name !== "." && name !== ".." && !/[\\/:\0]/.test(name);
const position = (value: unknown): value is Position => Array.isArray(value) && value.length === 3 && value.every(Number.isSafeInteger);

function targetOf(value: unknown): Target | null {
  const { kind, pack, functions, dimension, head } = record(value);
  if (kind === "function" && string(pack) && segment(pack) && strings(functions) && functions.length
    && new Set(functions).size === functions.length && functions.every(id => /^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(id))) {
    return { kind, pack, functions };
  }
  if (kind === "chain" && string(dimension) && BEDROCK_DIMENSIONS.has(dimension) && position(head)) return { kind, dimension, head };
  return null;
}

function verified(value: unknown): value is Verification {
  const { scenario, failedBefore, java, bedrock, runs, converter, sha256 } = record(value);
  return string(scenario) && failedBefore === true && java === "passed" && bedrock === "passed"
    && typeof runs === "number" && Number.isSafeInteger(runs) && runs >= 3 && string(converter) && hash(sha256);
}

/** Read regular files under the bundle, with per-file limits and no resolution through links. */
function readBundleFile(root: string, parts: string[], maxBytes: number): Buffer {
  let path = root;
  for (const part of parts.slice(0, -1)) {
    path = join(path, part);
    if (!lstatSync(path).isDirectory()) throw new Error("書き直しのディレクトリが不正です");
  }
  const fd = openSync(join(path, parts.at(-1)!), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) throw new Error("書き直しのファイル形式またはサイズが不正です");
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(fd, bytes, length, bytes.length - length, null);
      if (!read) break;
      length += read;
    }
    if (length !== stat.size) throw new Error("読み込み中に書き直しのサイズが変わりました");
    return bytes.subarray(0, length);
  } finally { closeSync(fd); }
}

type Patch = {
  keys: string[];
  digest: string;
  matches: (warning: ReportWarning) => boolean;
  apply: (copy: string) => void;
};

function functionPatch(source: string, root: string, opts: ConvertOptions, target: FunctionTarget, raw: unknown): Patch {
  const { pack, functions } = target;
  if (!Array.isArray(raw) || raw.length !== functions.length) throw new Error("対象関数ごとに files の項目が必要です");
  const { datapacks, dataVersion } = readJavaValidationContext(source);
  const packPath = join(source, "datapacks", pack);
  const packIndex = datapacks.indexOf(packPath);
  if (packIndex === -1) throw new Error("対象のデータパックが有効ではありません");
  const grammars = loadJavaGrammars();
  const override = opts.rewrite?.overrides?.commandsJson;
  const grammar = override ? overriddenGrammarVersion(grammars, dataVersion, override) : grammars.find(g => g.dataVersion === dataVersion);
  if (!grammar) throw new Error("関数のディレクトリを決める Java 文法がありません");
  const zipped = lstatSync(packPath).isFile();
  const entries = zipped ? readDatapackZip(packPath) : readDatapackDirectory(packPath);
  const remaining = new Set(functions);
  const layers = [...entries.keys()];
  const otherFiles = datapacks.map((path, index) => index === packIndex ? [] :
    [...(lstatSync(path).isFile() ? readDatapackZip(path) : readDatapackDirectory(path)).keys()]);
  const containsFunction = (paths: string[], relative: string): boolean =>
    paths.some(path => path === relative || path.endsWith(`/${relative}`));
  const files: FileEntry[] = [];
  const replacements = new Map<string, Buffer>();
  for (const value of raw) {
    const { path, originalSha256, sha256: replacementHash } = record(value);
    if (!string(path) || !(originalSha256 === null || hash(originalSha256)) || !hash(replacementHash)) throw new Error("files のパスまたはハッシュが不正です");
    const parts = path.split("/");
    const relative = parts.slice(2).join("/");
    const match = /^data\/([a-z0-9_.-]+)\/(functions?)\/([a-z0-9_./-]+)\.mcfunction$/.exec(relative);
    if (parts[0] !== "packs" || parts[1] !== pack || !parts.every(segment)
      || !match || match[2] !== grammar.source.functionDirectory || !remaining.delete(`${match[1]}:${match[3]}`)) throw new Error(`対象外の関数パスです: ${path}`);
    if (layers.some(key => key.endsWith(`/${relative}`))) throw new Error(`オーバーレイに同じ関数ファイルがあります: ${path}`);
    if (otherFiles.some((paths, index) => (originalSha256 === null || index > packIndex) && containsFunction(paths, relative))) {
      throw new Error(`別の有効なデータパックに同じ関数があります: ${path}`);
    }
    const original = entries.get(relative);
    if ((original ? sha256(original) : null) !== originalSha256) throw new Error(`元のハッシュが一致しません: ${path}`);
    const bytes = readBundleFile(root, parts, 16 * 1024 * 1024);
    if (sha256(bytes) !== replacementHash) throw new Error(`書き直しのハッシュが一致しません: ${path}`);
    files.push({ path, originalSha256, sha256: replacementHash });
    replacements.set(relative, bytes);
  }
  return {
    keys: files.map(({ path }) => path),
    digest: jsonHash([target.kind, pack, functions, files.map(f => [f.path, f.originalSha256, f.sha256])]),
    matches: w => (w.area === "datapack" && [...replacements.keys()].some(path => {
      const prefix = `${pack} ${path}`;
      return w.where === prefix || w.where.startsWith(prefix + ":") || w.where.startsWith(prefix + "（");
    })) || (w.area === "chain" && functions.some(id => w.where === `関数 ${id}` || w.where.startsWith(`関数 ${id}（`) || w.where.startsWith(`関数 ${id}／`))),
    apply(copy) {
      const destination = join(copy, "datapacks", pack);
      if (zipped) {
        const archive = new AdmZip(destination);
        for (const [path, bytes] of replacements) archive.addFile(path, bytes);
        archive.writeZip(destination);
      } else {
        for (const [path, bytes] of replacements) {
          const file = join(destination, path);
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, bytes);
        }
      }
    },
  };
}

/** Hash topology and original command text in execution order, including the enclosing dimension. */
function originalChainHash(blocks: readonly CommandBlockInfo[]): string {
  return jsonHash(blocks.map(b => [b.dimension, b.pos, b.kind, b.facing, b.conditional, b.auto, b.command]));
}

function chainPatch(source: string, opts: ConvertOptions, target: ChainTarget, entry: Record<string, unknown>): Patch {
  const { dimension, head } = target;
  const world = new JavaWorld(source);
  const groups = groupCommandChains(readWorldCommandBlocks(world, opts.rewrite!, dimension));
  const group = groups.find(({ blocks }) => blocks[0].pos.join() === head.join());
  if (!group || group.reason) throw new Error("開始座標に構成を確認できるチェーンがありません");
  const { blocks } = group;
  const { commands, originalSha256, sha256: replacementHash } = entry;
  if (originalChainHash(blocks) !== originalSha256) throw new Error("元のチェーンのハッシュが一致しません");
  if (!strings(commands) || commands.length !== blocks.length || commands.some(command => /[\r\n\0]/.test(command))) {
    throw new Error("元のチェーンと同じ数の1行コマンドが必要です");
  }
  if (jsonHash(commands) !== replacementHash) throw new Error("書き直したチェーンのハッシュが一致しません");
  const locations = blocks.map(block => reportSite(dimension, block.pos));
  return {
    keys: locations,
    digest: jsonHash([target.kind, dimension, head, originalSha256, replacementHash]),
    matches: w => (w.area === "chain" || w.area === "command_block") && locations.some(site =>
      w.where === site || [" から ", "（", "／", " の "].some(suffix => w.where.startsWith(site + suffix))),
    apply(copy) {
      const byRegion = new Map<string, Map<string, string>>();
      for (const [index, { pos }] of blocks.entries()) {
        const region = `r.${Math.floor(pos[0] / 512)}.${Math.floor(pos[2] / 512)}.mca`;
        if (!byRegion.has(region)) byRegion.set(region, new Map());
        byRegion.get(region)!.set(pos.join(), commands[index]!);
      }
      const regionDir = join(new JavaWorld(copy).dimensionDir(dimension), "region");
      for (const [region, replacements] of byRegion) {
        const file = join(regionDir, region);
        const rewritten = rewriteRegion(readFileSync(file), decompress, deflateSync, chunk => {
          let changed = false;
          for (const entity of blockEntities(chunk)) {
            const id = child(entity, "id");
            if (id?.type !== "string" || id.value !== "minecraft:command_block") continue;
            const key = ["x", "y", "z"].map(axis => child(entity, axis)?.value).join();
            const command = replacements.get(key);
            if (command === undefined) continue;
            entity.value.set("Command", nbt.string(command));
            replacements.delete(key);
            changed = true;
          }
          return changed ? chunk : undefined;
        });
        if (!rewritten || replacements.size) throw new Error("チェーンのコマンドブロックを書き換えられません");
        writeFileSync(file, rewritten);
      }
    },
  };
}

const actionWarnings = (source: string, opts: ConvertOptions): ReportWarning[] =>
  collectWarnings(analyzeWorldConversion(source, opts)).filter(w => w.severity === "action");

/** Preserve multiplicity, and ignore only line/column shifts within the same function and diagnostic. */
function warningKey(w: ReportWarning): string {
  const where = w.area === "datapack" && w.what !== undefined
    ? w.where.replace(/(\.mcfunction):\d+(?:（\d+〜\d+ 文字目）)?$/, "$1")
    : w.where;
  return JSON.stringify([w.area, w.code, where, w.what, w.detail]);
}

function checkWarnings(before: ReportWarning[], after: ReportWarning[], matches: Patch["matches"]): void {
  const remaining = new Map<string, number>();
  for (const warning of before) {
    if (matches(warning)) continue;
    const key = warningKey(warning);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const warning of after) {
    const key = warningKey(warning);
    const count = remaining.get(key) ?? 0;
    if (count === 0) throw new Error(`新しい、または対象に残った要対応: ${warning.code} ${warning.where}`);
    remaining.set(key, count - 1);
  }
}

/** Keep a candidate on a disposable copy until all gates pass. The caller owns work and removes it. */
export function stageTier3Rewrites(input: string, work: string, root: string, opts: ConvertOptions) {
  const manifest = record(JSON.parse(readBundleFile(root, ["rewrites.json"], 16 * 1024 * 1024).toString("utf8")));
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.rewrites)) throw new Error("rewrites.json の形式が不正です（schemaVersion: 1）");
  const rewrites: Tier3Result[] = [];
  const ids = new Map<unknown, number>();
  for (const raw of manifest.rewrites) {
    const { id } = record(raw);
    ids.set(id, (ids.get(id) ?? 0) + 1);
  }
  const adopted = new Set<string>();
  let source = input;
  let before: ReportWarning[] | undefined;
  for (const [index, raw] of manifest.rewrites.entries()) {
    const entry = record(raw);
    const { id, status, summary, differences, verification } = entry;
    const target = targetOf(entry.target);
    const result: Tier3Result = {
      id: string(id) ? id : `#${index + 1}`, target, status: "unsupported", reason: "",
      ...(string(summary) && { summary }), differences: strings(differences) ? differences : [], verification: verification ?? null,
    };
    let candidate: string | undefined;
    try {
      if (!string(id) || ids.get(id) !== 1 || !target || !strings(differences)) throw new Error("ID、対象、または Java との差の記録が不正です");
      if (status === "unsupported") {
        if (!string(entry.reason) || !Array.isArray(entry.files) || entry.files.length) throw new Error("未対応の項目には理由と空の files が必要です");
        result.reason = entry.reason;
        continue;
      }
      if (status !== "adopted") throw new Error("書き直しの status が不正です");
      if (!verified(verification)) throw new Error("検証の記録がないか、採用条件を満たしていません");
      const patch = target.kind === "function" ? functionPatch(source, root, opts, target, entry.files) : chainPatch(source, opts, target, entry);
      if (patch.digest !== verification.sha256) throw new Error("検証の記録と書き直しのハッシュが一致しません");
      if (patch.keys.some(key => adopted.has(key))) throw new Error("すでに採用した書き直しと対象が重なります");
      const refs = Array.isArray(entry.warnings) ? entry.warnings.map(record) : [];
      if (!refs.length || refs.some(ref => !string(ref.code) || !string(ref.where))) throw new Error("対象の警告コードと場所が必要です");
      before ??= actionWarnings(source, opts);
      if (!refs.every(ref => before!.some(w => patch.matches(w) && w.code === ref.code && w.where === ref.where))) {
        throw new Error("対象の要対応の警告が元の変換にありません");
      }
      candidate = mkdtempSync(join(work, "rewrite-"));
      const copy = join(candidate, "java");
      copyWorldTree(source, copy);
      patch.apply(copy);
      const after = actionWarnings(copy, opts);
      checkWarnings(before, after, patch.matches);
      if (source !== input) rmSync(dirname(source), { recursive: true, force: true });
      source = copy;
      candidate = undefined;
      before = after;
      for (const key of patch.keys) adopted.add(key);
      result.status = "adopted";
      result.reason = "検証記録とハッシュが一致し、対象の要対応が解消しました";
    } catch (error) {
      result.reason = error instanceof Error ? error.message : String(error);
    } finally {
      if (candidate !== undefined) rmSync(candidate, { recursive: true, force: true });
      rewrites.push(result);
    }
  }
  return { source, rewrites };
}
