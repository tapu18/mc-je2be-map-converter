// 変換レポートの警告に「参照の印」と「見た目だけの区分」の案を当てて数える（#1307）。
// 案の件数を出すための計測で、変換器の重大度やレポートは変えない（docs/proposals/report-impact.md）。
// 使い方:
//   node tools/report-impact-probe.ts <変換レポート.json> <Java ワールドのディレクトリ> <Java の版> [--json]
//
// 入力は読むだけで変更しない。既定の出力は件数だけで、コマンドの文面・タグ名・座標は出さない。
// --json は警告ごとの判定（警告の番号・区分・件数）を出す。
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { child, CommandParser, toCommandIR, type CommandIR, type NbtCompound, type NbtTag } from "@je2be/core";
import { reportSite, type ReportWarning } from "../packages/converter/src/convert-report.ts";
import { stateAccesses } from "../packages/converter/src/chain-hazards.ts";
import { loadGrammarTree, loadJavaGrammars } from "../packages/converter/src/java-grammars.ts";
import { JavaWorld } from "../packages/converter/src/java-world.ts";
import { readFunctionLines } from "../packages/converter/src/mcfunction-lines.ts";

type Nodes = CommandIR["context"][number]["nodes"];
type Selector = Extract<NonNullable<Nodes[number]["value"]>, { kind: "selector" }>["selector"];
interface Access { state: string; holder: string | undefined; write: boolean }
type Pos = [number, number, number];
interface Box { min: Pos; max: Pos }
export interface Site { id: string; ir: CommandIR; accesses: Access[]; calls: string[]; selectors: Selector[]; writes: Box[]; reads: Box[] }
export interface Entity { type: string; tags: string[] }
/** cosmetic: 見え方・聞こえ方が変わる。invisible: 見えなくなる。referenced: 対象をほかの行が使う。unknown: 参照が見つからない（影響がないとは言えない） */
export type Impact = "cosmetic" | "invisible" | "referenced" | "unknown";

const terminal = (ir: CommandIR): CommandIR => ir.command?.run ? terminal(ir.command.run) : ir;
const nodesOf = (ir: CommandIR): Nodes => [...ir.context.flatMap(step => step.nodes), ...(ir.command?.run ? nodesOf(ir.command.run) : ir.command?.nodes ?? [])];

/** 失敗してもスコア・タグ・ブロック・エンティティを変えない命令 */
const cosmeticCommands = new Set(["particle", "playsound", "stopsound"]);
const invisible = /のモデルは生成対象外/;
/** 見た目・聞こえ方の近似だけを知らせる警告 */
const cosmeticCodes = new Set(["ENTITY_DISPLAY_APPEARANCE", "CMD_DISPLAY_MODEL", "DP_ITEM_APPEARANCE", "CMD_ITEM_APPEARANCE", "ITEM_APPEARANCE_LOST"]);
const cosmeticDetail = /^display: |^summon NBT (?:未対応|近似)キー: (?:Silent|Invisible)\b/;
const cosmeticField = / の (?:Silent|Invisible)$/;

/** 命令の成否をほかが使う形か（execute store、return run）。チェーンの条件付きは呼び出し側で見る */
const consumed = (ir: CommandIR): boolean => ir.context.some(step => step.kind === "store") || ir.command?.name === "return" && ir.command.run !== undefined;

function summonTags(ir: CommandIR): string[] {
  const { command } = terminal(ir);
  if (command?.name !== "summon") return [];
  const nbt = command.nodes.find(node => node.value?.kind === "nbt")?.value;
  return nbt?.kind === "nbt" ? tagList(nbt.value) : [];
}
function tagList(value: NbtTag | undefined): string[] {
  const list = value?.type === "compound" ? value.value.get("Tags") : undefined;
  return list?.type === "list" ? list.value.flatMap(tag => tag.type === "string" ? [tag.value] : []) : [];
}

/** 絶対座標で書かれた範囲。相対座標とローカル座標は決められない */
function boxes(nodes: Nodes, names: readonly (readonly [string, string])[]): Box[] {
  const at = (name: string): Pos | undefined => {
    const value = nodes.find(node => node.kind === "argument" && node.name === name)?.value;
    if (value?.kind !== "coordinates" || value.coordinates.length !== 3 || value.coordinates.some(c => c.kind !== "absolute")) return undefined;
    return value.coordinates.map(c => Math.floor(c.value)) as Pos;
  };
  return names.flatMap(([from, to]) => {
    const a = at(from), b = at(to);
    return a && b ? [{ min: a.map((v, i) => Math.min(v, b[i]!)) as Pos, max: a.map((v, i) => Math.max(v, b[i]!)) as Pos }] : [];
  });
}
const overlaps = (a: Box, b: Box): boolean => a.min.every((v, i) => v <= b.max[i]! && b.min[i]! <= a.max[i]!);

export function siteOf(id: string, ir: CommandIR): Site {
  const accesses: Access[] = [], calls: string[] = [];
  // items は give・item・容器を 1 つの状態にまとめたもので、参照の相手を示せない。
  stateAccesses(ir, (state, write, holder) => { if (state !== "items") accesses.push({ state, write, holder }); }, (name, tag) => calls.push(`${tag ? "#" : ""}${name}`));
  for (const tag of summonTags(ir)) accesses.push({ state: `tag ${tag}`, write: true, holder: undefined });
  const { command } = terminal(ir), nodes = command?.nodes ?? [];
  const reads = ir.context.filter(step => step.kind === "if" || step.kind === "unless").flatMap(step => boxes(step.nodes, [["pos", "pos"], ["sourcePos", "sourcePos"], ["start", "end"]]));
  if (command?.name === "clone") reads.push(...boxes(nodes, [["begin", "end"]]));
  if (command?.name === "data") reads.push(...boxes(nodes, nodes[0]?.name === "get" ? [["targetPos", "targetPos"]] : [["sourcePos", "sourcePos"]]));
  const writes = command?.name === "fill" ? boxes(nodes, [["from", "to"]]) : command?.name === "setblock" ? boxes(nodes, [["pos", "pos"]])
    : command?.name === "data" && nodes[0]?.name !== "get" ? boxes(nodes, [["targetPos", "targetPos"]]) : [];
  return { id, ir, accesses, calls, writes, reads, selectors: nodesOf(ir).flatMap(node => node.value?.kind === "selector" ? [node.value.selector] : []) };
}

/** 保存個体を選び得るセレクタか。種類とタグだけを見て、保存時のタグを 1 つ以上名指しするものに限る */
function selects(selector: Selector, entity: Entity): boolean {
  let named = false;
  for (const { key, negated, value } of selector.arguments) {
    if (key === "type" && value.kind === "resource" && !value.tag && (value.id === entity.type) === Boolean(negated)) return false;
    if (key === "tag" && value.kind === "string" && value.value) {
      if (entity.tags.includes(value.value) === Boolean(negated)) return false;
      if (!negated) named = true;
    }
  }
  return named;
}

const uuidOf = (tag: NbtTag | undefined): string | undefined => {
  if (tag?.type !== "intArray") return undefined;
  const hex = [...tag.value].map(part => (Number(part) >>> 0).toString(16).padStart(8, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

function savedEntities(world: JavaWorld): Map<string, Entity> {
  const found = new Map<string, Entity>();
  const visit = (entity: NbtTag) => {
    if (entity.type !== "compound") return;
    const id = child(entity, "id"), uuid = uuidOf(child(entity, "UUID"));
    if (uuid && id?.type === "string") found.set(uuid, { type: id.value.includes(":") ? id.value : `minecraft:${id.value}`, tags: tagList(entity) });
    const riders = child(entity, "Passengers");
    if (riders?.type === "list") riders.value.forEach(visit);
  };
  for (const dimension of world.dimensions()) for (const chunk of world.chunks(dimension, "entities")) {
    const list = child(chunk as NbtCompound, "Entities");
    if (list?.type === "list") list.value.forEach(visit);
  }
  return found;
}

function functionFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? functionFiles(path) : name.endsWith(".mcfunction") ? [path] : [];
  });
}

/** successRead: 成否をほかのブロックが使い得るコマンドブロックの id */
export function judge(warnings: readonly ReportWarning[], sites: readonly Site[], entities: ReadonlyMap<string, Entity>, successRead: ReadonlySet<string> = new Set()): { impact: Impact; references: number }[] {
  const byId = new Map(sites.map(site => [site.id, site]));
  const readers = (states: readonly Access[], writes: readonly Box[], self?: string): number => sites.filter(site => site.id !== self && (
    site.accesses.some(read => !read.write && states.some(own => own.state === read.state && (own.holder === undefined || read.holder === undefined || own.holder === read.holder)))
    || writes.some(own => site.reads.some(read => overlaps(own, read))))).length;
  const tagged = (tags: readonly string[]): Access[] => tags.map(tag => ({ state: `tag ${tag}`, write: true, holder: undefined }));
  return warnings.map(warning => {
    const detail = warning.detail ?? "", what = warning.what ?? "";
    const site = byId.get(warning.area === "command_block" || warning.area === "chain"
      ? /（該当: (.+)）$/.exec(warning.where)?.[1] ?? warning.where.replace(/ から \d+ 個のチェーン$/, "")
      : warning.where.replace(/（\d+〜\d+ 文字目）$/, ""));
    const uuid = /UUID ([0-9a-f-]{36})/.exec(what)?.[1];
    const entity = uuid ? entities.get(uuid) : undefined;
    const related = /／関係: (.+)$/.exec(warning.where)?.[1];
    let references = 0;
    if (related) references = related.split("、").length + Number(/ ほか (\d+) 箇所$/.exec(related)?.[1] ?? 0);
    else if (entity) references = sites.filter(({ selectors }) => selectors.some(selector => selects(selector, entity))).length;
    else if (warning.area === "score") references = readers([{ state: warning.where.replace(/^スコア /, "score "), write: true, holder: undefined }], []);
    else if (site) references = readers(site.accesses.filter(access => access.write), site.writes, site.id) + site.calls.length;
    else if (warning.code === "CMD_DISPLAY_MODEL") {
      references = readers(tagged([...what.matchAll(/Tags:\[([^\]]*)\]/g)].flatMap(([, list]) => list!.split(",").map(tag => tag.trim().replace(/^["']|["']$/g, "")))), []);
    }
    const visualLine = site && cosmeticCommands.has(terminal(site.ir).command?.name ?? "") && !consumed(site.ir) && !successRead.has(site.id);
    const impact: Impact = cosmeticCodes.has(warning.code) || cosmeticDetail.test(detail) || cosmeticField.test(what) || visualLine
      ? invisible.test(detail) ? "invisible" : "cosmetic"
      : references ? "referenced" : "unknown";
    return { impact, references };
  });
}

function main(argv: readonly string[]) {
  const [reportFile, worldDir, version] = argv.filter(arg => !arg.startsWith("--"));
  if (!reportFile || !worldDir || !version) throw new Error("usage: node tools/report-impact-probe.ts <report.json> <Java world> <Java version> [--json]");
  const report = JSON.parse(readFileSync(reportFile, "utf8")) as { warnings: ReportWarning[]; commands?: { commandBlocks: { dimension: string; pos: number[]; java: string }[]; chains: { blocks: number[][]; head: { dimension: string } }[] } };
  const grammar = loadJavaGrammars().find(entry => entry.version === version);
  if (!grammar) throw new Error(`版別文法がない: ${version}`);
  const parser = new CommandParser(loadGrammarTree(grammar), grammar);
  const sites: Site[] = [];
  const skipped = { macro: 0, unparsed: 0 };
  const add = (id: string, source: string) => {
    if (source.startsWith("$")) { skipped.macro++; return; }
    const parsed = parser.parse(source);
    if (!parsed.ok) { skipped.unparsed++; return; }
    sites.push(siteOf(id, toCommandIR(source.replace(/^\//, ""), parsed.nodes)));
  };
  const packs = join(worldDir, "datapacks");
  if (existsSync(packs)) for (const pack of readdirSync(packs)) {
    if (!statSync(join(packs, pack)).isDirectory()) throw new Error("ZIP のデータパックは展開してから渡す");
    for (const file of functionFiles(join(packs, pack))) {
      const lines = readFunctionLines(readFileSync(file, "utf8"));
      if (lines.ok) for (const { text, line } of lines.lines) if (text && !text.startsWith("#")) add(`${pack} ${relative(join(packs, pack), file)}:${line}`, text);
    }
  }
  for (const { dimension, pos, java } of report.commands?.commandBlocks ?? []) if (java.trim()) add(reportSite(dimension, pos as Pos), java.trim());
  // 条件付きかどうかはレポートにないので、2 個以上のチェーンのブロックはすべて成否を使われるとみなす。
  const successRead = new Set((report.commands?.chains ?? []).filter(chain => chain.blocks.length > 1).flatMap(chain => chain.blocks.map(pos => reportSite(chain.head.dimension, pos as Pos))));
  const verdicts = judge(report.warnings, sites, savedEntities(new JavaWorld(worldDir)), successRead);
  if (argv.includes("--json")) {
    console.log(JSON.stringify(report.warnings.map(({ code, severity }, index) => ({ index, code, severity, ...verdicts[index] }))));
    return;
  }
  console.log(`行とコマンドブロック ${sites.length}、数えなかったマクロ行 ${skipped.macro}、解析できない行 ${skipped.unparsed}\n`);
  const impacts = ["cosmetic", "invisible", "referenced", "unknown"] as const;
  console.log("| 重大度 | コード | 件数 | 見た目だけ | 見えなくなる | 参照あり | 参照が見つからない |\n| --- | --- | ---: | ---: | ---: | ---: | ---: |");
  const rows = new Map<string, number[]>();
  for (const [index, { severity, code }] of report.warnings.entries()) {
    if (severity === "info") continue;
    for (const key of [`${severity} | ${code}`, `${severity} | （計）`]) {
      const row = rows.get(key) ?? [0, 0, 0, 0];
      row[impacts.indexOf(verdicts[index]!.impact)]!++;
      rows.set(key, row);
    }
  }
  for (const [key, row] of [...rows].sort(([a], [b]) => a.localeCompare(b))) console.log(`| ${key} | ${row.reduce((a, b) => a + b, 0)} | ${row.join(" | ")} |`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
